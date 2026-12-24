import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useAuctionWinnerDeliveryAddress } from '@/hooks/useAuctionWinnerDeliveryAddress/useAuctionWinnerDeliveryAddress';
import { useMarketplaceLocksPayment } from '@/hooks/useMarketplaceLocksPayment/useMarketplaceLocksPayment';
import { useMarketplaceOrderPayment } from '@/hooks/useMarketplaceOrderPayment/useMarketplaceOrderPayment';
import {
  CHECKOUT_HOLD_COPY,
  formatOrderInstant,
  holderUnboundCopy,
  UNBOUND_BACK_CANCEL_REASON,
} from '@/libs/commerce/checkout-hold';
import { PAYPAL_CHECKOUT_URL_REFUSED_COPY } from '@/libs/commerce/fiat-checkout-url';
import {
  LOCKS_ADMISSION_COPY,
  LOCKS_TERMINAL_REASON_COPY,
  LOCKS_TERMINAL_REASONS,
} from '@/libs/commerce/locks-lifecycle';
import { installTranslatorDomGuard, uninstallTranslatorDomGuard } from '@/libs/dom/translator-dom-guard';
import { createOrderFixture, createPaymentFixture } from '@/test/fixtures/commerce/orders';
import { createPaykitOrderFixture } from '@/test/fixtures/commerce/paykit-orders';
import { setupFixedDateLocale } from '@/test-utils/date-locale';
import { translateTextNodes } from '@/test-utils/page-translator';
import { setStoreSeller } from '@/test-utils/store-mode';
import { asOpaque } from '@/test-utils/type-assertions';
import { MarketplacePaymentStatusCard } from './MarketplacePaymentStatusCard';

setupFixedDateLocale('en-US');

const runtime = vi.hoisted(() => ({
  deployEnv: 'production' as 'production' | 'staging' | undefined,
  paykitServerApi: 'fork' as 'fork' | 'upstream',
  locksUrl: 'https://locks.example.com' as string | null,
}));
const auth = vi.hoisted(() => ({ currentUserPubky: 's'.repeat(52) }));
const buyerWallet = vi.hoisted(() => ({
  state: 'payable' as 'checking' | 'payable' | 'not_payable' | 'unsupported' | 'unverified' | 'unknown',
  calls: [] as { buyerPubky: string | null; enabled: boolean }[],
  watchCalls: [] as boolean[],
  recheck: vi.fn(),
}));

vi.mock('@/libs/runtime-config/runtime-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/libs/runtime-config/runtime-config')>();
  return {
    ...actual,
    getDeployEnv: () => runtime.deployEnv,
    getLocksUrl: () => runtime.locksUrl,
    getPaykitServerApi: () => runtime.paykitServerApi,
  };
});

const locksView = vi.hoisted(() => ({ overrides: {} as Record<string, unknown> }));

vi.mock('@/hooks/useMarketplaceLocksPayment/useMarketplaceLocksPayment', () => ({
  useMarketplaceLocksPayment: vi.fn(() => ({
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
    ...locksView.overrides,
  })),
}));

vi.mock('@/hooks/useBuyerPaykitWallet/useBuyerPaykitWallet', () => ({
  useBuyerPaykitWallet: (buyerPubky: string | null, enabled: boolean, watch = false) => {
    buyerWallet.calls.push({ buyerPubky, enabled });
    buyerWallet.watchCalls.push(watch);
    return { state: enabled ? buyerWallet.state : 'idle', recheck: buyerWallet.recheck };
  },
}));

vi.mock('@/hooks/useMarketplaceOrderPayment/useMarketplaceOrderPayment', () => ({
  useMarketplaceOrderPayment: vi.fn(() => ({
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
  })),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getOrFetchListing: vi.fn(async () => ({ digitalLock: null })),
    getOrFetchListingIfFound: vi.fn(async () => ({ digitalLock: null })),
    getDeliveryAddresses: vi.fn(async () => []),
    executeMarketplaceCommand: vi.fn(async () => ({ ok: true })),
  },
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string }) => unknown) =>
    selector({ currentUserPubky: auth.currentUserPubky }),
}));

describe('MarketplacePaymentStatusCard', () => {
  beforeEach(() => {
    runtime.deployEnv = 'production';
    runtime.paykitServerApi = 'fork';
    runtime.locksUrl = 'https://locks.example.com';
    auth.currentUserPubky = 's'.repeat(52);
    buyerWallet.state = 'payable';
    buyerWallet.calls = [];
    buyerWallet.watchCalls = [];
    buyerWallet.recheck.mockReset();
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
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
    });
  });

  it('renders every null seller observation fact as Not provided without hiding the CTA', () => {
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });
    const order = createOrderFixture('pending_payment', {
      paymentId: payment.id,
      paymentMethod: 'bitcoin',
      paykitRequestState: 'awaiting_seller_confirmation',
      paykitObservation: {
        txid: null,
        observedSats: null,
        confirmations: null,
        amountMatched: null,
        disappeared: null,
        observedAt: null,
      },
    });

    render(
      <MarketplacePaymentStatusCard
        order={order}
        payment={payment}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('seller-bitcoin-confirm-prompt')).toHaveTextContent(/^Confirm you received /);
    expect(screen.getAllByText('Not provided')).toHaveLength(7);
  });

  it('prompts the seller with the exact bitcoin amount once a payment is seen', () => {
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          paymentId: payment.id,
          paymentMethod: 'bitcoin',
          paykitRequestState: 'awaiting_seller_confirmation',
          paykitTotalSats: 1_303,
          merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
          bitcoinPayable: { amountMinor: 1_303, currency: 'SAT', exponent: 0 },
          subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
          shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
          total: { amountMinor: 1_303, currency: 'BTC', exponent: 8 },
        })}
        payment={payment}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('seller-bitcoin-confirm-prompt')).toHaveTextContent('Confirm you received ₿1,303');
    expect(screen.queryByText(/Open Bitkit to (?:approve and )?pay/)).not.toBeInTheDocument();
  });

  it('focuses the confirmation reason after static validation fails', async () => {
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });
    const order = createOrderFixture('pending_payment', {
      paymentId: payment.id,
      paymentMethod: 'bitcoin',
      paykitRequestState: 'awaiting_seller_confirmation',
      paykitObservation: {},
    });
    render(
      <MarketplacePaymentStatusCard
        order={order}
        payment={payment}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    const reason = screen.getByLabelText('Seller note (optional)');
    fireEvent.change(reason, { target: { value: 'x'.repeat(501) } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm payment received' }));

    await waitFor(() => expect(reason).toHaveFocus());
  });

  it.each(['transaction-service', 'locks-paykit', 'unavailable'] as const)(
    'does not show a production money warning in %s mode',
    (adapterMode) => {
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment')}
          payment={createPaymentFixture('awaiting_entitlement')}
          isBuyer
          adapterMode={adapterMode}
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

      expect(screen.queryByRole('note')).not.toBeInTheDocument();
      expect(
        screen.queryByText('Real money. Payments are final and go directly to the seller.'),
      ).not.toBeInTheDocument();
    },
  );

  it('shows the staging notice on a staging deploy', () => {
    runtime.deployEnv = 'staging';
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', { paymentMethod: 'bitcoin' })}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByRole('note')).toHaveTextContent('Staging environment — test rails, no real funds move');
    expect(screen.queryByText(/Real money/)).not.toBeInTheDocument();
  });

  it('says USDT is real on a staging deploy when the order offers USDT', () => {
    runtime.deployEnv = 'staging';
    const { order, payment } = createPaykitOrderFixture('unpaid');
    render(
      <MarketplacePaymentStatusCard
        order={order}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByRole('note')).toHaveTextContent(
      'Staging environment. Bitcoin payments use test funds; USDT is real USDT0 on Arbitrum One.',
    );
    expect(screen.queryByText(/no real funds move/)).not.toBeInTheDocument();
  });

  it.each([
    [['BTC', 'USDT'], 'Staging environment. Bitcoin payments use test funds; USDT is real USDT0 on Arbitrum One.'],
    [['BTC'], 'Staging environment — test rails, no real funds move'],
  ] as const)('follows the picker on a staging order with no method bound yet (%j)', (paykitAssets, note) => {
    runtime.deployEnv = 'staging';
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: ['paykit'],
      paykitAssets: [...paykitAssets],
      bitcoinOfferUnavailable: false,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });
    const { order, payment } = createPaykitOrderFixture('unpaid', { paymentMethod: null, acceptedAssets: null });
    render(
      <MarketplacePaymentStatusCard
        order={order}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('order-payment-method-paykit')).toBeInTheDocument();
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  it('does not show a production money warning when the deploy environment is unknown', () => {
    runtime.deployEnv = undefined;
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment')}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(screen.queryByText(/Real money/)).not.toBeInTheDocument();
  });

  it('shows the sandbox badge without any payment notice, even on a staging deploy', () => {
    runtime.deployEnv = 'staging';
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment')}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="sandbox"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByText('Sandbox · simulated payment · no real funds')).toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('does not show the payment notice for sellers or terminal orders', () => {
    const payment = createPaymentFixture('awaiting_entitlement');
    const seller = render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', { paymentId: payment.id })}
        payment={payment}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(seller.queryByRole('note')).not.toBeInTheDocument();

    seller.unmount();
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('completed', { paymentId: payment.id })}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('keeps the PayPal payment report secondary and submits the optional reference', async () => {
    const payment = createPaymentFixture('awaiting_entitlement');
    const order = createOrderFixture('pending_payment', {
      paymentId: payment.id,
      paymentMethod: 'paypal',
      fiatCheckoutUrl: 'https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=seller%40example.com',
      fiatVerification: 'seller-attested',
    });

    render(
      <MarketplacePaymentStatusCard
        order={order}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByRole('link', { name: 'Continue to PayPal' })).toHaveAttribute('href', order.fiatCheckoutUrl);
    expect(screen.queryByText('Seller-attested')).not.toBeInTheDocument();
    expect(screen.queryByText('Confirmed by seller')).not.toBeInTheDocument();
    expect(screen.queryByText('If the window ends, the item restocks.')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Report payment' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Already paid?' }));
    expect(screen.getByText(/PayPal account before confirming receipt/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'PayPal transaction ID (optional)' }), {
      target: { value: 'PAYPAL-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Report payment' }));
    expect(vi.mocked(useMarketplaceOrderPayment).mock.results.at(-1)?.value.markPaid).toHaveBeenCalledWith(
      'PAYPAL-123',
    );
  });

  it.each([
    ['an origin that is not PayPal', 'https://www.paypal.com.example.net/cgi-bin/webscr?cmd=_xclick'],
    ['plain http', 'http://www.paypal.com/cgi-bin/webscr?cmd=_xclick'],
  ])('shows an error instead of a PayPal link whose checkout URL has %s', (_case, fiatCheckoutUrl) => {
    const payment = createPaymentFixture('awaiting_entitlement');
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          paymentId: payment.id,
          paymentMethod: 'paypal',
          fiatCheckoutUrl,
          fiatVerification: 'seller-attested',
        })}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.queryByRole('link', { name: 'Continue to PayPal' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /PayPal/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('paypal-checkout-url-refused')).toHaveTextContent(PAYPAL_CHECKOUT_URL_REFUSED_COPY);
  });

  it('shows a reported PayPal payment as awaiting confirmation without asking for another payment', () => {
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          paymentMethod: 'paypal',
          fiatCheckoutUrl: 'https://www.paypal.com/checkout',
          fiatVerification: 'seller-attested',
          paymentReportedAt: '2026-10-08T12:00:00.000Z',
          fiatTransactionRef: 'PAYPAL-123',
        })}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Payment reported');
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for PayPal or the seller to confirm receipt.');
    expect(screen.getByRole('status')).toHaveTextContent('Transaction ID: PAYPAL-123');
    expect(screen.queryByRole('link', { name: 'Continue to PayPal' })).not.toBeInTheDocument();
    expect(screen.queryByText('Confirmed by seller')).not.toBeInTheDocument();
  });

  it('tells the buyer PayPal reported their payment and the seller confirms it', () => {
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          paymentMethod: 'paypal',
          fiatCheckoutUrl: 'https://www.paypal.com/checkout',
          paymentConfirmation: 'seller',
          gatewayPaymentSeenAt: '2026-10-28T09:00:00.000Z',
          holdExpiresAt: '2026-10-29T09:00:00.000Z',
        })}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    const status = screen.getByTestId('paypal-payment-seen-buyer');
    expect(status).toHaveTextContent('PayPal reported your payment');
    expect(status).toHaveTextContent('The seller checks their PayPal account and confirms receipt');
    expect(status).toHaveTextContent('Your item stays reserved until');
    expect(screen.queryByRole('link', { name: 'Continue to PayPal' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Pay by /)).not.toBeInTheDocument();
  });

  it('asks the seller to confirm a payment PayPal reported on a seller-confirmed order', () => {
    const confirmReceived = vi.fn();
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: null,
      paykitAssets: [],
      bitcoinOfferUnavailable: false,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived,
    });
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          paymentMethod: 'paypal',
          fiatCheckoutUrl: 'https://www.paypal.com/checkout',
          paymentConfirmation: 'seller',
          gatewayPaymentSeenAt: '2026-10-28T09:00:00.000Z',
          fiatTransactionRef: '7XP31449AB123456C',
        })}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    const prompt = screen.getByTestId('seller-paypal-confirm');
    expect(prompt).toHaveTextContent(/PayPal reported a payment of .+ \(ref 7XP31449AB123456C\)/);
    fireEvent.click(within(prompt).getByRole('button', { name: 'Confirm payment received' }));
    expect(confirmReceived).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['seller', /When PayPal reports it, you confirm receipt here/],
    ['automatic', /PayPal’s notification usually completes the order automatically/],
  ] as const)('tells a %s-confirmed seller what happens before PayPal reports', (paymentConfirmation, copy) => {
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          paymentMethod: 'paypal',
          fiatCheckoutUrl: 'https://www.paypal.com/checkout',
          paymentConfirmation,
        })}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(screen.getByTestId('seller-paypal-awaiting')).toHaveTextContent(copy);
    expect(screen.queryByRole('button', { name: 'Confirm payment received' })).not.toBeInTheDocument();
  });

  it('lets the seller still confirm a reported PayPal payment after the checkout expired, and tells the buyer', () => {
    const confirmReceived = vi.fn();
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: null,
      paykitAssets: [],
      bitcoinOfferUnavailable: false,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived,
    });
    const expired = createOrderFixture('cancelled', {
      paymentMethod: 'paypal',
      fiatCheckoutUrl: 'https://www.paypal.com/checkout',
      paymentConfirmation: 'seller',
      gatewayPaymentSeenAt: '2026-10-28T09:00:00.000Z',
      receiptId: null,
      cancellationReason: 'payment window elapsed',
    });
    const { unmount } = render(
      <MarketplacePaymentStatusCard
        order={expired}
        payment={createPaymentFixture('expired')}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    const seller = screen.getByTestId('paypal-seen-expired-seller');
    expect(seller).toHaveTextContent('This checkout ended before you confirmed the payment PayPal reported.');
    fireEvent.click(within(seller).getByRole('button', { name: 'Confirm payment received' }));
    expect(confirmReceived).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/window elapsed before a verified payment arrived/)).not.toBeInTheDocument();
    unmount();

    render(
      <MarketplacePaymentStatusCard
        order={expired}
        payment={createPaymentFixture('expired')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(screen.getByTestId('paypal-seen-expired-buyer')).toHaveTextContent('Message the seller');
  });

  it('confirms and releases a digital purchase in one step', () => {
    const digitalLines = (order: ReturnType<typeof createOrderFixture>) =>
      order.lines.map((line) => ({ ...line, fulfillment: 'digital' as const, digitalKind: 'file' as const }));
    const paykitPayment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });
    const bitcoin = createOrderFixture('pending_payment', {
      paymentId: paykitPayment.id,
      paymentMethod: 'bitcoin',
      fulfillment: 'digital',
      paykitRequestState: 'awaiting_seller_confirmation',
      paykitObservation: { amountMatched: true },
    });
    const { unmount } = render(
      <MarketplacePaymentStatusCard
        order={{ ...bitcoin, lines: digitalLines(bitcoin) }}
        payment={paykitPayment}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: 'Confirm payment and release' })).toBeInTheDocument();
    unmount();

    const paypal = createOrderFixture('pending_payment', {
      paymentMethod: 'paypal',
      fiatCheckoutUrl: 'https://www.paypal.com/checkout',
      fulfillment: 'digital',
      paymentConfirmation: 'seller',
      gatewayPaymentSeenAt: '2026-10-28T09:00:00.000Z',
    });
    render(
      <MarketplacePaymentStatusCard
        order={{ ...paypal, lines: digitalLines(paypal) }}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(
      within(screen.getByTestId('seller-paypal-confirm')).getByRole('button', { name: 'Confirm payment and release' }),
    ).toBeInTheDocument();
  });

  it('names the release on a late PayPal confirmation of a digital purchase', () => {
    const confirmReceived = vi.fn();
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: null,
      paykitAssets: [],
      bitcoinOfferUnavailable: false,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived,
    });
    const expired = createOrderFixture('cancelled', {
      paymentMethod: 'paypal',
      fiatCheckoutUrl: 'https://www.paypal.com/checkout',
      fulfillment: 'digital',
      paymentConfirmation: 'seller',
      gatewayPaymentSeenAt: '2026-10-28T09:00:00.000Z',
      receiptId: null,
      cancellationReason: 'payment window elapsed',
    });
    render(
      <MarketplacePaymentStatusCard
        order={{
          ...expired,
          lines: expired.lines.map((line) => ({
            ...line,
            fulfillment: 'digital' as const,
            digitalKind: 'file' as const,
          })),
        }}
        payment={createPaymentFixture('expired')}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    const seller = screen.getByTestId('paypal-seen-expired-seller');
    fireEvent.click(within(seller).getByRole('button', { name: 'Confirm payment and release' }));
    expect(confirmReceived).toHaveBeenCalledTimes(1);
  });

  it('explains when Bitcoin is temporarily unavailable while other methods remain available', () => {
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: ['paypal'],
      paykitAssets: ['BTC'],
      bitcoinOfferUnavailable: true,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });

    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment')}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(
      screen.getByText('Bitcoin is temporarily unavailable. Other payment methods are unaffected.'),
    ).toBeInTheDocument();
    expect(screen.getByText('The item is held for you once a payment starts.', { exact: false })).toBeInTheDocument();
    expect(screen.queryByText(/never holds funds/i)).not.toBeInTheDocument();
  });

  it('says Paykit is unreachable instead of "the seller has not set up any payment methods"', () => {
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: [],
      paykitAssets: [],
      bitcoinOfferUnavailable: true,
      paykitOutage: true,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });

    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment')}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByText('Paykit is temporarily unreachable, retrying…')).toBeInTheDocument();
    expect(screen.queryByText(/The seller has not set up any payment methods yet/)).not.toBeInTheDocument();
  });

  it('disables the Paykit entry while Paykit is down, with rail-free copy, and keeps PayPal usable', () => {
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: ['paykit', 'paypal'],
      paykitAssets: ['BTC', 'USDT'],
      bitcoinOfferUnavailable: true,
      paykitOutage: true,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });

    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment')}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('order-payment-method-paykit')).toBeDisabled();
    expect(screen.getByTestId('order-payment-method-paykit')).toHaveTextContent('Continue with Paykit');
    expect(screen.queryByTestId('order-payment-method-bitcoin')).not.toBeInTheDocument();
    expect(screen.queryByTestId('order-payment-method-usdt')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue with PayPal' })).toBeEnabled();
    expect(
      screen.getByText('Paykit is temporarily unreachable, retrying… Paykit returns on its own; PayPal is unaffected.'),
    ).toBeInTheDocument();
  });

  it('shows the neutral retrying notice, with no rail named, when Paykit is down and nothing else is offered', () => {
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: [],
      paykitAssets: [],
      bitcoinOfferUnavailable: true,
      paykitOutage: true,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });

    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment')}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    const notice = screen.getByRole('status');
    expect(notice).toHaveAttribute('data-surface', 'order-paykit-outage');
    expect(notice).toHaveTextContent('Paykit is temporarily unreachable, retrying…');
    expect(notice).toHaveTextContent('Paying with Paykit will unlock on its own as soon as Paykit is back.');
    expect(notice).not.toHaveTextContent(/bitcoin|usdt/i);
  });

  it.each(['cancelled', 'refunded_external', 'closed', 'completed'] as const)(
    'does not show payment instructions for terminal %s orders',
    (state) => {
      const payment = createPaymentFixture('awaiting_entitlement');

      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture(state, { paymentId: payment.id })}
          payment={payment}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

      expect(screen.queryByText('Awaiting payment')).not.toBeInTheDocument();
      expect(screen.queryByText(/seller has not set up any payment methods/i)).not.toBeInTheDocument();
    },
  );

  it('removes the confirmed status box when its labels are in the order row', () => {
    const payment = createPaymentFixture('confirmed');
    const { container } = render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('paid', { paymentId: payment.id })}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
        confirmedStatusInOrderLabels
      />,
    );
    expect(screen.queryByText('Payment confirmed')).not.toBeInTheDocument();
    expect(container.querySelector('[data-surface="marketplace-payment-status-card"]')).toBeNull();
    expect(container.querySelector('[data-surface="marketplace-payment-details"]')).toBeEmptyDOMElement();
  });

  it('keeps seller-confirmed payment warnings when the confirmed labels move out', () => {
    const payment = createPaymentFixture('confirmed', { adapter: 'paykit', confirmations: 0 });
    const { container } = render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('paid', {
          paymentId: payment.id,
          paymentMethod: 'bitcoin',
          paykitRequestState: 'confirmed',
        })}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
        confirmedStatusInOrderLabels
      />,
    );
    expect(screen.getByTestId('bitcoin-seller-confirmed-before-chain')).toBeInTheDocument();
    expect(container.querySelector('[data-surface="marketplace-payment-status-card"]')).toBeNull();
  });

  it('keeps confirmed Locks delivery visible after order completion', () => {
    const payment = createPaymentFixture('confirmed', { adapter: 'locks' });

    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('completed', { paymentId: payment.id })}
        payment={payment}
        isBuyer
        adapterMode="locks-paykit"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByText('Payment confirmed')).toBeInTheDocument();
  });

  it('offers the Locks payment request on an unbound Locks order, with no method bind', async () => {
    runtime.paykitServerApi = 'upstream';
    vi.mocked(CommerceController.getOrFetchListingIfFound).mockResolvedValueOnce({
      digitalLock: { policyUri: 'pubky://lock', criterionId: 'c', contentPath: 'p', resourceHash: 'h' },
    } as never);
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'sandbox' });

    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', { paymentId: payment.id, paymentMethod: null })}
        payment={payment}
        isBuyer
        adapterMode="locks-paykit"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(await screen.findByRole('button', { name: /Request payment in your wallet/ })).toBeInTheDocument();
    expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false });
  });

  it('keeps method-bind and buyer-wallet hooks disabled while listing metadata is loading in locks-paykit mode', async () => {
    runtime.paykitServerApi = 'upstream';
    let resolveListing!: (value: Awaited<ReturnType<typeof CommerceController.getOrFetchListingIfFound>>) => void;
    vi.mocked(CommerceController.getOrFetchListingIfFound).mockImplementationOnce(
      () => new Promise((resolve) => (resolveListing = resolve)),
    );
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: ['paykit', 'paypal'],
      paykitAssets: ['BTC'],
      bitcoinOfferUnavailable: false,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'sandbox' });

    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', { paymentId: payment.id, paymentMethod: null })}
        payment={payment}
        isBuyer
        adapterMode="locks-paykit"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('order-payment-locks-loading')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /PayPal|Bitkit/i })).not.toBeInTheDocument();
    expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false });
    expect(buyerWallet.calls.at(-1)).toMatchObject({ enabled: false });

    await act(async () => {
      resolveListing(
        asOpaque<Awaited<ReturnType<typeof CommerceController.getOrFetchListingIfFound>>>({
          digitalLock: { policyUri: 'pubky://lock', criterionId: 'c', contentPath: 'p', resourceHash: 'h' },
        }),
      );
    });

    expect(await screen.findByRole('button', { name: /Request payment in your wallet/ })).toBeInTheDocument();
    expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false });
    expect(buyerWallet.calls.every((call) => call.enabled === false)).toBe(true);
  });

  it('pauses method-bind controls with retry when listing metadata cannot be read in locks-paykit mode', async () => {
    runtime.paykitServerApi = 'upstream';
    const digitalLock = { policyUri: 'pubky://lock', criterionId: 'c', contentPath: 'p', resourceHash: 'h' };
    vi.mocked(CommerceController.getOrFetchListingIfFound)
      .mockRejectedValueOnce(new Error('homeserver offline'))
      .mockResolvedValueOnce(
        asOpaque<Awaited<ReturnType<typeof CommerceController.getOrFetchListingIfFound>>>({ digitalLock }),
      );
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'sandbox' });

    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', { paymentId: payment.id, paymentMethod: null })}
        payment={payment}
        isBuyer
        adapterMode="locks-paykit"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(await screen.findByTestId('order-payment-locks-load-error')).toBeInTheDocument();
    expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false });

    fireEvent.click(screen.getByTestId('order-payment-locks-retry'));

    expect(await screen.findByRole('button', { name: /Request payment in your wallet/ })).toBeInTheDocument();
    expect(CommerceController.getOrFetchListingIfFound).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['fork', 'paypal'],
    ['upstream', 'paypal'],
    ['fork', 'paykit'],
    ['upstream', 'paykit'],
  ] as const)(
    'keeps bound %s %s digital orders on their method flow without hijacking into Locks',
    async (paykitServerApi, paymentMethod) => {
      runtime.paykitServerApi = paykitServerApi;
      vi.mocked(CommerceController.getOrFetchListingIfFound).mockResolvedValue(
        asOpaque<Awaited<ReturnType<typeof CommerceController.getOrFetchListingIfFound>>>({
          digitalLock: { policyUri: 'pubky://lock', criterionId: 'c', contentPath: 'p', resourceHash: 'h' },
        }),
      );
      const payment = createPaymentFixture('awaiting_entitlement', {
        adapter: paymentMethod === 'paypal' ? 'paypal' : 'paykit',
      });
      const order = createOrderFixture('pending_payment', {
        paymentId: payment.id,
        fulfillment: 'digital',
        paymentMethod,
        fiatCheckoutUrl: paymentMethod === 'paypal' ? 'https://www.paypal.com/cgi-bin/webscr?cmd=_xclick' : null,
      });

      render(
        <MarketplacePaymentStatusCard
          order={order}
          payment={payment}
          isBuyer
          adapterMode="locks-paykit"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

      expect(CommerceController.getOrFetchListingIfFound).not.toHaveBeenCalled();
      expect(screen.queryByTestId('order-payment-locks-loading')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Request payment in your wallet/ })).not.toBeInTheDocument();
      expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: true });
      if (paymentMethod === 'paypal') {
        expect(screen.getByRole('link', { name: /Continue to PayPal/i })).toBeInTheDocument();
      } else {
        expect(screen.getByText(/Pay in Bitkit/i)).toBeInTheDocument();
      }
    },
  );

  it.each(['upstream', 'fork'] as const)(
    'fails closed with explicit unavailable notice on unbound %s Locks orders when PUBKY_RUNTIME_LOCKS_URL is omitted',
    async (paykitServerApi) => {
      runtime.paykitServerApi = paykitServerApi;
      runtime.locksUrl = null;
      vi.mocked(CommerceController.getOrFetchListingIfFound).mockResolvedValueOnce(
        asOpaque<Awaited<ReturnType<typeof CommerceController.getOrFetchListingIfFound>>>({
          digitalLock: { policyUri: 'pubky://lock', criterionId: 'c', contentPath: 'p', resourceHash: 'h' },
        }),
      );
      const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'sandbox' });

      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment', { paymentId: payment.id, paymentMethod: null })}
          payment={payment}
          isBuyer
          adapterMode="locks-paykit"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

      expect(await screen.findByTestId('order-payment-locks-unavailable')).toHaveTextContent(
        'Digital items unlocked through Locks are not available in this deployment.',
      );
      expect(screen.queryByRole('button', { name: /Request payment in your wallet/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /PayPal|Bitkit/i })).not.toBeInTheDocument();
      expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false });
    },
  );

  it('keeps configured fork-mode unbound orders on the method flow without querying Locks metadata', () => {
    runtime.paykitServerApi = 'fork';
    runtime.locksUrl = 'https://locks.example.com';
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'sandbox' });

    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', { paymentId: payment.id, paymentMethod: null })}
        payment={payment}
        isBuyer
        adapterMode="locks-paykit"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(CommerceController.getOrFetchListingIfFound).not.toHaveBeenCalled();
    expect(screen.queryByTestId('order-payment-locks-unavailable')).not.toBeInTheDocument();
    expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: true });
  });

  it.each([
    ['awaiting_entitlement', 'pending_payment'],
    ['confirmed', 'paid'],
  ] as const)(
    'shows explicit unavailable notice instead of dead or hidden Locks actions on existing adapter=locks %s orders without PUBKY_RUNTIME_LOCKS_URL',
    async (paymentState, orderState) => {
      runtime.paykitServerApi = 'upstream';
      runtime.locksUrl = null;
      locksView.overrides = { correlation: { id: 'c', registered: true, window_expires_at: null } };
      try {
        vi.mocked(CommerceController.getOrFetchListingIfFound).mockResolvedValueOnce(
          asOpaque<Awaited<ReturnType<typeof CommerceController.getOrFetchListingIfFound>>>({
            digitalLock: { policyUri: 'pubky://lock', criterionId: 'c', contentPath: 'p', resourceHash: 'h' },
          }),
        );
        const payment = createPaymentFixture(paymentState, { adapter: 'locks' });

        render(
          <MarketplacePaymentStatusCard
            order={createOrderFixture(orderState, { paymentId: payment.id, paymentMethod: null })}
            payment={payment}
            isBuyer
            adapterMode="locks-paykit"
            advancePayment={async () => false}
            onPaymentChanged={() => {}}
          />,
        );

        expect(await screen.findByTestId('order-payment-locks-unavailable')).toHaveTextContent(
          'Digital items unlocked through Locks are not available in this deployment.',
        );
        expect(
          screen.queryByRole('button', { name: /Request payment in your wallet|Unlock content/ }),
        ).not.toBeInTheDocument();
        expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false });
      } finally {
        locksView.overrides = {};
      }
    },
  );

  it('blocks unbound digitalLock orders from paying via PayPal/Paykit in transaction-service store mode when Locks are off', async () => {
    setStoreSeller('s'.repeat(52));
    runtime.paykitServerApi = 'fork';
    runtime.locksUrl = null;
    try {
      vi.mocked(CommerceController.getOrFetchListingIfFound).mockResolvedValueOnce(
        asOpaque<Awaited<ReturnType<typeof CommerceController.getOrFetchListingIfFound>>>({
          digitalLock: { policyUri: 'pubky://lock', criterionId: 'c', contentPath: 'p', resourceHash: 'h' },
        }),
      );
      vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
        availableMethods: ['paykit', 'paypal'],
        paykitAssets: ['BTC'],
        bitcoinOfferUnavailable: false,
        paykitOutage: false,
        configError: null,
        deliveryAddress: null,
        pendingAction: null,
        bind: vi.fn(),
        markPaid: vi.fn(),
        confirmReceived: vi.fn(),
      });
      const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });

      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment', {
            paymentId: payment.id,
            fulfillment: 'digital',
            paymentMethod: null,
          })}
          payment={payment}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

      expect(await screen.findByTestId('order-payment-locks-unavailable')).toHaveTextContent(
        'Digital items unlocked through Locks are not available in this deployment.',
      );
      expect(screen.queryByRole('button', { name: /PayPal|Bitkit|Request payment/i })).not.toBeInTheDocument();
      expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.every(([args]) => args.enabled === false)).toBe(true);
    } finally {
      setStoreSeller(undefined);
    }
  });

  it.each([
    ['awaiting_entitlement', 'pending_payment'],
    ['confirmed', 'paid'],
  ] as const)(
    'shows the Locks unavailable alert on already-bound adapter=locks %s orders in transaction-service store mode',
    async (paymentState, orderState) => {
      setStoreSeller('s'.repeat(52));
      runtime.paykitServerApi = 'fork';
      runtime.locksUrl = null;
      try {
        vi.mocked(CommerceController.getOrFetchListingIfFound).mockResolvedValueOnce(
          asOpaque<Awaited<ReturnType<typeof CommerceController.getOrFetchListingIfFound>>>({
            digitalLock: { policyUri: 'pubky://lock', criterionId: 'c', contentPath: 'p', resourceHash: 'h' },
          }),
        );
        const payment = createPaymentFixture(paymentState, { adapter: 'locks' });

        render(
          <MarketplacePaymentStatusCard
            order={createOrderFixture(orderState, { paymentId: payment.id, paymentMethod: null })}
            payment={payment}
            isBuyer
            adapterMode="transaction-service"
            advancePayment={async () => false}
            onPaymentChanged={() => {}}
          />,
        );

        expect(await screen.findByTestId('order-payment-locks-unavailable')).toHaveTextContent(
          'Digital items unlocked through Locks are not available in this deployment.',
        );
        expect(screen.queryByRole('button', { name: /PayPal|Bitkit|Unlock content/i })).not.toBeInTheDocument();
        expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.every(([args]) => args.enabled === false)).toBe(true);
      } finally {
        setStoreSeller(undefined);
      }
    },
  );

  it('recovers Locks metadata when a missing listing becomes available on a later order poll', async () => {
    runtime.paykitServerApi = 'upstream';
    const digitalLock = { policyUri: 'pubky://lock', criterionId: 'c', contentPath: 'p', resourceHash: 'h' };
    vi.mocked(CommerceController.getOrFetchListingIfFound)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ digitalLock } as never);
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'sandbox' });
    const order = createOrderFixture('pending_payment', { paymentId: payment.id, paymentMethod: null });
    const props = {
      order,
      payment,
      isBuyer: true,
      adapterMode: 'locks-paykit' as const,
      advancePayment: async () => false,
      onPaymentChanged: () => {},
    };
    const { rerender } = render(<MarketplacePaymentStatusCard {...props} />);

    await waitFor(() => expect(CommerceController.getOrFetchListingIfFound).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('order-payment-locks-load-error')).toBeInTheDocument();
    expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false });
    expect(vi.mocked(useMarketplaceLocksPayment).mock.calls.at(-1)?.[0].digitalLock).toBeNull();
    expect(CommerceController.getOrFetchListing).not.toHaveBeenCalled();

    // Orders polling replaces the lines array even when the order revision is unchanged.
    rerender(
      <MarketplacePaymentStatusCard {...props} order={{ ...order, lines: order.lines.map((line) => ({ ...line })) }} />,
    );

    expect(await screen.findByRole('button', { name: /Request payment in your wallet/ })).toBeInTheDocument();
    expect(CommerceController.getOrFetchListingIfFound).toHaveBeenCalledTimes(2);
    expect(vi.mocked(useMarketplaceLocksPayment).mock.calls.at(-1)?.[0].digitalLock).toEqual(digitalLock);
  });

  it.each(['fork', 'upstream'] as const)(
    'keeps payment selection pending with retry when a digital listing is missing in standalone %s locks-paykit mode without LOCKS_URL',
    async (paykitServerApi) => {
      runtime.paykitServerApi = paykitServerApi;
      runtime.locksUrl = null;
      const digitalLock = { policyUri: 'pubky://lock', criterionId: 'c', contentPath: 'p', resourceHash: 'h' };
      vi.mocked(CommerceController.getOrFetchListingIfFound)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(
          asOpaque<Awaited<ReturnType<typeof CommerceController.getOrFetchListingIfFound>>>({ digitalLock }),
        );
      vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
        availableMethods: ['paykit', 'paypal'],
        paykitAssets: ['BTC'],
        bitcoinOfferUnavailable: false,
        paykitOutage: false,
        configError: null,
        deliveryAddress: null,
        pendingAction: null,
        bind: vi.fn(),
        markPaid: vi.fn(),
        confirmReceived: vi.fn(),
      });
      const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });

      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment', {
            paymentId: payment.id,
            fulfillment: 'digital',
            paymentMethod: null,
          })}
          payment={payment}
          isBuyer
          adapterMode="locks-paykit"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

      expect(await screen.findByTestId('order-payment-locks-load-error')).toBeInTheDocument();
      expect(screen.getByTestId('order-payment-locks-retry')).toBeInTheDocument();
      expect(screen.queryByTestId('order-payment-method-paykit')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /PayPal|Paykit/i })).not.toBeInTheDocument();
      expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.every(([args]) => args.enabled === false)).toBe(true);
      expect(buyerWallet.calls.every((call) => call.enabled === false)).toBe(true);

      fireEvent.click(screen.getByTestId('order-payment-locks-retry'));

      expect(await screen.findByTestId('order-payment-locks-unavailable')).toHaveTextContent(
        'Digital items unlocked through Locks are not available in this deployment.',
      );
      expect(CommerceController.getOrFetchListingIfFound).toHaveBeenCalledTimes(2);
      expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.every(([args]) => args.enabled === false)).toBe(true);
      expect(screen.queryByTestId('order-payment-method-paykit')).not.toBeInTheDocument();
    },
  );

  it('enables payment selection once retry confirms a previously missing digital listing has no digitalLock', async () => {
    runtime.paykitServerApi = 'fork';
    runtime.locksUrl = null;
    vi.mocked(CommerceController.getOrFetchListingIfFound)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(
        asOpaque<Awaited<ReturnType<typeof CommerceController.getOrFetchListingIfFound>>>({ digitalLock: undefined }),
      );
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: ['paykit', 'paypal'],
      paykitAssets: ['BTC'],
      bitcoinOfferUnavailable: false,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });

    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          paymentId: payment.id,
          fulfillment: 'digital',
          paymentMethod: null,
        })}
        payment={payment}
        isBuyer
        adapterMode="locks-paykit"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(await screen.findByTestId('order-payment-locks-load-error')).toBeInTheDocument();
    expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: false });

    fireEvent.click(screen.getByTestId('order-payment-locks-retry'));

    expect(await screen.findByTestId('order-payment-method-paykit')).toBeInTheDocument();
    expect(CommerceController.getOrFetchListingIfFound).toHaveBeenCalledTimes(2);
    expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0]).toMatchObject({ enabled: true });
  });

  describe('Locks invoice admission (pubky/locks#72)', () => {
    const registered = { id: 'c', registered: true, window_expires_at: null };
    const renderAwaiting = () => {
      const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'locks' });
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment', { paymentId: payment.id })}
          payment={payment}
          isBuyer
          adapterMode="locks-paykit"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );
    };

    afterEach(() => {
      locksView.overrides = {};
    });

    it('shows Reader wallet setup needed while the request is admitted, with no new request action', () => {
      locksView.overrides = {
        correlation: registered,
        admission: { kind: 'in_flight', readerWalletSetupNeeded: true, stalled: false },
      };
      renderAwaiting();

      expect(screen.getByTestId('locks-reader-wallet-setup')).toHaveTextContent(LOCKS_ADMISSION_COPY.walletSetupTitle);
      expect(screen.getByTestId('locks-reader-wallet-setup')).toHaveTextContent(
        'This page keeps checking, so you don’t need to request the payment again.',
      );
      expect(screen.getByText(/Payment request sent/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Request payment in your wallet|Retry registration/ })).toBeNull();
      expect(screen.queryByTestId('locks-admission-stalled')).toBeNull();
    });

    it('offers Check again, in place of the sent-request line, once the admission deadline has long passed', () => {
      const resumePolling = vi.fn();
      locksView.overrides = {
        correlation: registered,
        resumePolling,
        admission: { kind: 'in_flight', readerWalletSetupNeeded: false, stalled: true },
      };
      renderAwaiting();

      expect(screen.getByTestId('locks-admission-stalled')).toHaveTextContent(LOCKS_ADMISSION_COPY.stalledTitle);
      expect(screen.getByTestId('locks-admission-stalled')).toHaveTextContent(LOCKS_ADMISSION_COPY.stalledBody);
      expect(screen.queryByText(/Payment request sent/)).toBeNull();
      expect(screen.queryByRole('button', { name: /Request payment|Retry registration/ })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: LOCKS_ADMISSION_COPY.stalledAction }));
      expect(resumePolling).toHaveBeenCalledTimes(1);
    });

    it('drops the translated sent-request line when the request stalls', () => {
      installTranslatorDomGuard();
      try {
        const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'locks' });
        const card = () => (
          <MarketplacePaymentStatusCard
            order={createOrderFixture('pending_payment', { paymentId: payment.id })}
            payment={payment}
            isBuyer
            adapterMode="locks-paykit"
            advancePayment={async () => false}
            onPaymentChanged={() => {}}
          />
        );
        locksView.overrides = {
          correlation: registered,
          admission: { kind: 'in_flight', readerWalletSetupNeeded: false, stalled: false },
        };
        const { container, rerender } = render(card());
        translateTextNodes(container);

        locksView.overrides = {
          correlation: registered,
          admission: { kind: 'in_flight', readerWalletSetupNeeded: false, stalled: true },
        };
        rerender(card());

        expect(screen.getByTestId('locks-admission-stalled')).toHaveTextContent(LOCKS_ADMISSION_COPY.stalledTitle);
        expect(container).not.toHaveTextContent(/Payment request sent/);
      } finally {
        uninstallTranslatorDomGuard();
      }
    });

    it('keeps the wallet-setup notice above the stalled notice', () => {
      locksView.overrides = {
        correlation: registered,
        admission: { kind: 'in_flight', readerWalletSetupNeeded: true, stalled: true },
      };
      renderAwaiting();

      expect(screen.getByTestId('locks-reader-wallet-setup')).toBeInTheDocument();
      expect(screen.getByTestId('locks-admission-stalled')).toBeInTheDocument();
    });

    it('keeps the sent-request line, with no action, for a pending task that is not stalled', () => {
      locksView.overrides = {
        correlation: registered,
        admission: { kind: 'in_flight', readerWalletSetupNeeded: false, stalled: false },
      };
      renderAwaiting();

      expect(screen.getByText(/Payment request sent/)).toBeInTheDocument();
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByTestId('locks-admission-stalled')).toBeNull();
    });

    it.each([
      ['reader_not_payable', LOCKS_ADMISSION_COPY.readerNotPayable],
      ['admission_deadline_exceeded', LOCKS_ADMISSION_COPY.admissionDeadlineExceeded],
      ['invoice_conflict', LOCKS_ADMISSION_COPY.invoiceConflict],
      ['admission_failed', LOCKS_ADMISSION_COPY.admissionFailed],
      ['failed', LOCKS_ADMISSION_COPY.failed],
    ] as const)('shows the %s admission failure in place of the wait, with no retry', (failure, copy) => {
      locksView.overrides = { correlation: registered, admission: { kind: 'failed', failure } };
      renderAwaiting();

      expect(screen.getByTestId('locks-admission-failed')).toHaveTextContent(copy);
      expect(screen.queryByText(/Payment request sent/)).toBeNull();
      expect(screen.queryByTestId('locks-reader-wallet-setup')).toBeNull();
      expect(screen.queryByRole('button', { name: /Request payment|Retry|Check again/ })).toBeNull();
    });

    describe('expired by the payment request (terminal reason)', () => {
      const renderExpired = (adapter: 'locks' | 'paykit' = 'locks', isBuyer = true) => {
        const payment = createPaymentFixture('expired', { adapter });
        render(
          <MarketplacePaymentStatusCard
            order={createOrderFixture('cancelled', { paymentId: payment.id, cancellationReason: null })}
            payment={payment}
            isBuyer={isBuyer}
            adapterMode="locks-paykit"
            advancePayment={async () => false}
            onPaymentChanged={() => {}}
          />,
        );
      };

      it.each(LOCKS_TERMINAL_REASONS)('shows the %s reason in place of the generic window copy', (reason) => {
        locksView.overrides = { correlation: registered, admission: { kind: 'expired', reason } };
        renderExpired();

        expect(screen.getByTestId('locks-terminal-reason')).toHaveTextContent(LOCKS_TERMINAL_REASON_COPY[reason]);
        expect(screen.queryByText(/marketplace payment window elapsed/)).toBeNull();
      });

      it('keeps the generic expired copy when the Lock Server gave no known reason', () => {
        locksView.overrides = { correlation: registered, admission: { kind: 'settled' } };
        renderExpired();

        expect(screen.queryByTestId('locks-terminal-reason')).toBeNull();
        expect(screen.getByText(/marketplace payment window elapsed/)).toBeInTheDocument();
      });

      it.each([
        ['the seller', 'locks', false],
        ['a payment that is not a Locks payment', 'paykit', true],
      ] as const)('does not show a Locks reason to %s', (_label, adapter, isBuyer) => {
        locksView.overrides = {
          correlation: registered,
          admission: { kind: 'expired', reason: 'payment_request_rejected' },
        };
        renderExpired(adapter, isBuyer);
        expect(screen.queryByTestId('locks-terminal-reason')).toBeNull();
      });
    });
  });

  it('renders unbound hold copy and cancels checkout from the method picker', async () => {
    const onPaymentChanged = vi.fn();
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: ['paykit', 'paypal'],
      paykitAssets: ['BTC'],
      bitcoinOfferUnavailable: false,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });
    const holdExpiresAt = '2026-08-20T21:15:00.000Z';
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', { holdExpiresAt, holdSource: 'checkout' })}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={onPaymentChanged}
      />,
    );

    expect(screen.getByText(holderUnboundCopy(holdExpiresAt), { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('Real money. Payments are final and go directly to the seller.')).not.toBeInTheDocument();
    expect(screen.queryByText(/Choose how to pay/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/pays the seller directly/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/never holds funds/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel checkout' }));
    await waitFor(() =>
      expect(CommerceController.executeMarketplaceCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'order.cancel_request',
          payload: expect.objectContaining({ reason: UNBOUND_BACK_CANCEL_REASON }),
        }),
      ),
    );
    await waitFor(() => expect(onPaymentChanged).toHaveBeenCalled());
  });

  describe('an auction winner order that still needs its delivery address', () => {
    const reservationEnd = '2026-08-20T21:30:00.000Z';
    const bind = vi.fn();

    function mockWinnerPayment(order: ReturnType<typeof createOrderFixture>, needsAddress: boolean) {
      vi.mocked(useMarketplaceOrderPayment).mockImplementation(() => {
        const winner = useAuctionWinnerDeliveryAddress({
          sellerPubky: order.sellerPubky,
          orderId: order.id,
          enabled: needsAddress,
        });
        return {
          availableMethods: ['paykit', 'paypal'],
          paykitAssets: ['BTC'],
          bitcoinOfferUnavailable: false,
          paykitOutage: false,
          configError: null,
          deliveryAddress: needsAddress ? winner : null,
          pendingAction: null,
          bind,
          markPaid: vi.fn(),
          confirmReceived: vi.fn(),
        };
      });
    }

    function renderWinner(order: ReturnType<typeof createOrderFixture>) {
      render(
        <MarketplacePaymentStatusCard
          order={order}
          payment={createPaymentFixture('awaiting_entitlement')}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );
    }

    beforeEach(() => {
      bind.mockReset();
      auth.currentUserPubky = 'b'.repeat(52);
    });

    it('asks where to ship above the payment methods and states the reservation end as the deadline', () => {
      const order = createOrderFixture('pending_payment', {
        paymentMethod: null,
        holdExpiresAt: reservationEnd,
        auctionAggregateId: 'listing:seller_boots',
        shippingAddressRequired: true,
      });
      mockWinnerPayment(order, true);
      renderWinner(order);

      const section = screen.getByTestId('auction-delivery-address');
      expect(section).toHaveTextContent('Delivery address');
      expect(section).toHaveTextContent('Auctions ship to you.');
      expect(screen.getByLabelText('Full name')).toBeInTheDocument();
      expect(screen.getByText(holderUnboundCopy(reservationEnd), { exact: false })).toBeInTheDocument();
      expect(section.compareDocumentPosition(screen.getByRole('button', { name: /Paykit/ }))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    it('binds the chosen method through the payment hook, which seals the address', () => {
      const order = createOrderFixture('pending_payment', {
        paymentMethod: null,
        auctionAggregateId: 'listing:seller_boots',
        shippingAddressRequired: true,
      });
      mockWinnerPayment(order, true);
      renderWinner(order);

      fireEvent.click(screen.getByRole('button', { name: /PayPal/ }));

      expect(bind).toHaveBeenCalledWith('paypal');
    });

    it('shows no address form once the order has one', () => {
      const order = createOrderFixture('pending_payment', {
        paymentMethod: null,
        auctionAggregateId: 'listing:seller_boots',
        shippingAddressRequired: false,
      });
      mockWinnerPayment(order, false);
      renderWinner(order);

      expect(screen.queryByTestId('auction-delivery-address')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Paykit/ })).toBeInTheDocument();
    });
  });

  it('keeps a Bitkit 2.6 buyer off Bitcoin on the method picker and leaves PayPal open', () => {
    const buyer = 'b'.repeat(52);
    auth.currentUserPubky = buyer;
    buyerWallet.state = 'unsupported';
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: ['paykit', 'paypal'],
      paykitAssets: ['BTC'],
      bitcoinOfferUnavailable: false,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', { holdSource: 'checkout' })}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(buyerWallet.calls).toContainEqual({ buyerPubky: buyer, enabled: true });
    const notice = screen.getByTestId('order-payment-bitkit-unsupported');
    expect(notice).toHaveAttribute('role', 'alert');
    expect(notice).toHaveTextContent('Bitcoin checkout does not support Bitkit 2.6 yet');
    expect(notice).toHaveTextContent('You can pay with PayPal instead.');
    expect(screen.getByRole('button', { name: /Paykit/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /PayPal/ })).toBeEnabled();
  });

  it('holds Bitcoin on the method picker until an unverified wallet is checked again', () => {
    buyerWallet.state = 'unverified';
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: ['paykit', 'paypal'],
      paykitAssets: ['BTC'],
      bitcoinOfferUnavailable: false,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', { holdSource: 'checkout' })}
        payment={createPaymentFixture('awaiting_entitlement')}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    const notice = screen.getByTestId('order-payment-bitkit-unverified');
    expect(notice).toHaveAttribute('role', 'alert');
    expect(notice).toHaveTextContent("Couldn't verify your Bitcoin wallet");
    expect(screen.getByRole('button', { name: /Paykit/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /PayPal/ })).toBeEnabled();
    fireEvent.click(screen.getByTestId('order-payment-bitkit-unverified-recheck'));
    expect(buyerWallet.recheck).toHaveBeenCalledTimes(1);
  });

  it('holds Bitcoin on the method picker while checking, then leaves it open for a payable or unchecked wallet', () => {
    vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
      availableMethods: ['paykit', 'paypal'],
      paykitAssets: ['BTC'],
      bitcoinOfferUnavailable: false,
      paykitOutage: false,
      configError: null,
      deliveryAddress: null,
      pendingAction: null,
      bind: vi.fn(),
      markPaid: vi.fn(),
      confirmReceived: vi.fn(),
    });
    const props = {
      order: createOrderFixture('pending_payment', { holdSource: 'checkout' }),
      payment: createPaymentFixture('awaiting_entitlement'),
      adapterMode: 'transaction-service' as const,
      advancePayment: async () => false,
      onPaymentChanged: () => {},
    };
    buyerWallet.state = 'checking';
    const { rerender } = render(<MarketplacePaymentStatusCard {...props} isBuyer />);
    expect(screen.getByRole('button', { name: /Paykit/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /PayPal/ })).toBeEnabled();
    expect(screen.getByText('Checking your Bitkit wallet…')).toBeInTheDocument();

    buyerWallet.state = 'payable';
    rerender(<MarketplacePaymentStatusCard {...props} isBuyer />);
    expect(screen.getByRole('button', { name: /Paykit/ })).toBeEnabled();
    expect(screen.queryByText('Checking your Bitkit wallet…')).not.toBeInTheDocument();
    expect(screen.queryByTestId('order-payment-bitkit-unsupported')).not.toBeInTheDocument();

    buyerWallet.state = 'unknown';
    rerender(<MarketplacePaymentStatusCard {...props} isBuyer />);
    expect(screen.getByRole('button', { name: /Paykit/ })).toBeEnabled();

    // A seller viewing the order never triggers the buyer wallet read.
    buyerWallet.calls = [];
    buyerWallet.state = 'unsupported';
    rerender(<MarketplacePaymentStatusCard {...props} isBuyer={false} />);
    expect(buyerWallet.calls.every((call) => !call.enabled)).toBe(true);
    expect(screen.queryByTestId('order-payment-bitkit-unsupported')).not.toBeInTheDocument();
  });

  describe('resumed Paykit connection', () => {
    const renderResumed = (api: 'fork' | 'upstream' = 'upstream') => {
      runtime.paykitServerApi = api;
      auth.currentUserPubky = 'b'.repeat(52);
      buyerWallet.state = 'not_payable';
      const bind = vi.fn();
      vi.mocked(useMarketplaceOrderPayment).mockReturnValue({
        availableMethods: ['paykit', 'paypal'],
        paykitAssets: ['BTC'],
        bitcoinOfferUnavailable: false,
        paykitOutage: false,
        configError: null,
        deliveryAddress: null,
        pendingAction: null,
        bind,
        markPaid: vi.fn(),
        confirmReceived: vi.fn(),
      });
      const props = {
        order: createOrderFixture('pending_payment', {
          holdSource: 'checkout',
          holdExpiresAt: '2030-08-20T21:15:00.000Z',
        }),
        payment: createPaymentFixture('awaiting_entitlement'),
        isBuyer: true,
        adapterMode: 'transaction-service' as const,
        advancePayment: vi.fn(async () => false),
        onPaymentChanged: vi.fn(),
      };
      return { ...render(<MarketplacePaymentStatusCard {...props} />), props, bind };
    };

    it('keeps the incompatible download guide out of fork checkout and explains the code before binding', () => {
      const { bind } = renderResumed('fork');
      const notice = screen.getByTestId('order-payment-bitkit-required');
      expect(notice).toHaveTextContent('does not support Bitkit 2.6 or later yet');
      expect(within(notice).queryByRole('link')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Connect Bitkit' })).not.toBeInTheDocument();
      expect(screen.getByTestId('bitcoin-payment-code-note')).toHaveTextContent('₿1–₿999');
      expect(screen.getByRole('button', { name: 'Continue with Paykit' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Continue with PayPal' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
      expect(buyerWallet.recheck).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(bind).not.toHaveBeenCalled();
    });

    it('verifies the pubky before continuing the same order, without paying from the guide', () => {
      const { rerender, props, bind } = renderResumed();
      const next = screen.getByRole('button', { name: 'Continue with Paykit' });
      expect(next).toBeDisabled();
      fireEvent.click(next);
      expect(bind).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Continue with PayPal' })).toBeEnabled();
      expect(screen.getByTestId('order-payment-bitkit-required')).toHaveTextContent(
        'Use your marketplace pubky in Bitkit to receive a payment request.',
      );

      fireEvent.click(screen.getByRole('button', { name: 'Connect Bitkit' }));
      expect(screen.getByRole('dialog', { name: 'Connect Bitkit' })).toBeVisible();
      expect(screen.getByTestId('buyer-bitkit-account')).toHaveTextContent(props.order.buyerPubky);
      expect(buyerWallet.recheck).toHaveBeenCalledTimes(1);
      expect(buyerWallet.watchCalls.at(-1)).toBe(true);

      buyerWallet.state = 'checking';
      rerender(<MarketplacePaymentStatusCard {...props} />);
      expect(next).toBeDisabled();
      buyerWallet.state = 'payable';
      rerender(<MarketplacePaymentStatusCard {...props} />);
      fireEvent.click(screen.getByRole('button', { name: 'Continue checkout' }));
      expect(screen.queryByRole('dialog', { name: 'Connect Bitkit' })).not.toBeInTheDocument();
      expect(buyerWallet.watchCalls.at(-1)).toBe(false);
      expect(bind).not.toHaveBeenCalled();
      expect(next).toBeEnabled();
      expect(screen.getByText(holderUnboundCopy(props.order.holdExpiresAt), { exact: false })).toBeInTheDocument();
      expect(vi.mocked(useMarketplaceOrderPayment).mock.calls.at(-1)?.[0].order).toBe(props.order);
      fireEvent.click(next);
      expect(bind).toHaveBeenCalledExactlyOnceWith('paykit');
      expect(props.advancePayment).not.toHaveBeenCalled();
    });

    it('keeps a failed setup check blocked after closing while PayPal stays available', () => {
      const { rerender, props, bind } = renderResumed();
      fireEvent.click(screen.getByRole('button', { name: 'Connect Bitkit' }));
      buyerWallet.state = 'unknown';
      rerender(<MarketplacePaymentStatusCard {...props} />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByRole('button', { name: 'Continue with Paykit' })).toBeDisabled();
      expect(screen.getByTestId('order-payment-bitkit-unverified')).toBeInTheDocument();
      expect(buyerWallet.watchCalls.at(-1)).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: 'Continue with PayPal' }));
      expect(bind).toHaveBeenCalledExactlyOnceWith('paypal');
    });

    it('requires verification after checking a missing wallet without opening the guide', () => {
      const { rerender, props, bind } = renderResumed();
      fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
      expect(buyerWallet.recheck).toHaveBeenCalledTimes(1);
      buyerWallet.state = 'unknown';
      rerender(<MarketplacePaymentStatusCard {...props} />);
      expect(screen.getByRole('button', { name: 'Continue with Paykit' })).toBeDisabled();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(bind).not.toHaveBeenCalled();
    });

    it.each(['pubky', 'order', 'bound', 'expired', 'seller'] as const)(
      'closes the guide and stops checks when the %s context changes',
      (change) => {
        const { rerender, props, bind } = renderResumed();
        fireEvent.click(screen.getByRole('button', { name: 'Connect Bitkit' }));
        expect(buyerWallet.watchCalls.at(-1)).toBe(true);
        if (change === 'pubky') auth.currentUserPubky = 'c'.repeat(52);
        const order =
          change === 'order'
            ? { ...props.order, id: '00000000-0000-4000-8000-000000000987' }
            : change === 'bound'
              ? { ...props.order, paymentMethod: 'bitcoin' as const }
              : props.order;
        rerender(
          <MarketplacePaymentStatusCard
            {...props}
            order={order}
            payment={change === 'expired' ? { ...props.payment, state: 'expired' } : props.payment}
            isBuyer={change !== 'seller'}
          />,
        );
        expect(screen.queryByRole('dialog', { name: 'Connect Bitkit' })).not.toBeInTheDocument();
        expect(buyerWallet.watchCalls.at(-1)).toBe(false);
        expect(bind).not.toHaveBeenCalled();
        if (change === 'expired' || change === 'bound' || change === 'seller') {
          expect(screen.queryByRole('button', { name: 'Connect Bitkit' })).not.toBeInTheDocument();
        }
      },
    );
  });

  it('keeps the payment deadline visible while waiting for the wallet', () => {
    const holdExpiresAt = '2026-08-20T21:15:00.000Z';
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          holdExpiresAt,
          holdSource: 'bind',
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
        })}
        payment={createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' })}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('paykit-delivery-status')).toHaveTextContent(
      `Waiting for Bitkit. Keep Bitkit open to receive the payment request. Pay by ${formatOrderInstant(holdExpiresAt)}.`,
    );
    expect(screen.queryByText(`Pay by ${formatOrderInstant(holdExpiresAt)}.`)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel checkout' })).not.toBeInTheDocument();
  });

  it('says the Bitcoin request is waiting for the wallet, then delivered, never "delivered" at activation', () => {
    const renderBound = (paykitDeliveryState: string | null) =>
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment', {
            holdExpiresAt: '2026-08-20T21:15:00.000Z',
            holdSource: 'bind',
            paymentMethod: 'bitcoin',
            paykitRequestState: 'pending',
            paykitDeliveryState,
          })}
          payment={createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' })}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );
    for (const state of [null, 'pending']) {
      const { unmount } = renderBound(state);
      expect(screen.getByTestId('paykit-delivery-status')).toHaveTextContent(
        'Waiting for Bitkit. Keep Bitkit open to receive the payment request.',
      );
      expect(screen.queryByText(/delivered privately/)).not.toBeInTheDocument();
      const help = screen.getByRole('button', { name: 'Need help?' });
      expect(help).toHaveAttribute('aria-expanded', 'false');
      expect(help.closest('[data-surface="marketplace-payment-status-card"]')).toBeNull();
      expect(screen.getByTestId('paykit-seller-contact')).toBeVisible();
      expect(screen.getByTestId('paykit-seller-contact')).toHaveTextContent(
        'If this seller is not in your Bitkit contacts',
      );
      expect(screen.getByTestId('paykit-handshake-qr')).toBeInTheDocument();
      expect(screen.getByTestId('paykit-bitkit-link')).toHaveAttribute(
        'href',
        expect.stringMatching(/^bitkit:\/\/contact\?pubky=pubky/),
      );
      expect(screen.getByText('If the payment window ends, the item returns to stock.')).toBeVisible();
      fireEvent.click(help);
      expect(screen.getByText(/After you pay/)).toBeVisible();
      unmount();
    }
    const { unmount } = renderBound('delivered');
    expect(screen.getByTestId('paykit-delivery-status')).toHaveTextContent(
      `Payment request sent. Open Bitkit to approve and pay by Aug 20, 2026, 9:15 PM.`,
    );
    expect(screen.getByTestId('paykit-delivery-status')).not.toHaveTextContent(/contact/);
    fireEvent.click(screen.getByRole('button', { name: 'Need help?' }));
    expect(screen.getByText(/After you pay/)).not.toHaveTextContent(/contact/);
    expect(screen.getByTestId('paykit-seller-contact')).toBeVisible();
    expect(screen.queryByText(/Delivered/)).not.toBeInTheDocument();
    unmount();
  });

  it('replaces translated Bitcoin instructions when a request arrives or delivery fails', () => {
    const card = (delivery: 'pending' | 'delivered' | 'failed') => (
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          holdExpiresAt: '2026-08-20T21:15:00.000Z',
          holdSource: 'bind',
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
          paykitDeliveryState: delivery,
        })}
        payment={createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' })}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />
    );
    installTranslatorDomGuard();
    try {
      const { container, rerender } = render(card('pending'));
      translateTextNodes(screen.getByTestId('paykit-delivery-status'));
      rerender(card('delivered'));
      expect(screen.getByTestId('paykit-delivery-status')).toHaveTextContent(/Payment request sent/);
      expect(container).not.toHaveTextContent(/Waiting for Bitkit/);

      translateTextNodes(screen.getByTestId('paykit-delivery-status'));
      rerender(card('failed'));
      expect(screen.getByTestId('paykit-delivery-failed')).toHaveTextContent(/couldn.t confirm/i);
      expect(container).not.toHaveTextContent(/Payment request sent|Waiting for Bitkit/);
    } finally {
      uninstallTranslatorDomGuard();
    }
  });

  describe('auction winner pay-by deadline', () => {
    const HOLD = '2026-08-20T21:15:00.000Z';
    const REQUEST = '2026-08-20T21:07:00.000Z';
    const renderAuction = (overrides: Record<string, unknown>) =>
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment', {
            holdExpiresAt: HOLD,
            holdSource: 'bind',
            paymentMethod: 'bitcoin',
            paykitDeliveryState: 'delivered',
            auctionAggregateId: 'listing:seller_boots',
            ...overrides,
          })}
          payment={createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' })}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

    it('shows the activated Paykit request deadline, the wallet deadline', () => {
      renderAuction({ paykitRequestState: 'pending', paykitExpiresAt: REQUEST });

      expect(screen.getByTestId('paykit-delivery-status')).toHaveTextContent(`pay by Aug 20, 2026, 9:07 PM.`);
      expect(screen.getByTestId('paykit-delivery-status')).not.toHaveTextContent('Aug 20, 2026, 9:15 PM');
    });

    it('shows the reservation-based deadline before the request activates', () => {
      renderAuction({ paykitRequestState: 'preparing', paykitExpiresAt: null });

      expect(screen.getByTestId('paykit-delivery-status')).toHaveTextContent(`pay by Aug 20, 2026, 9:15 PM.`);
    });

    it('keeps the hold deadline on an ordinary bitcoin order', () => {
      renderAuction({ auctionAggregateId: null, paykitRequestState: 'pending', paykitExpiresAt: REQUEST });

      expect(screen.getByTestId('paykit-delivery-status')).toHaveTextContent(`pay by Aug 20, 2026, 9:15 PM.`);
    });
  });

  it('stops telling the buyer to pay once the payment has been seen', () => {
    const deadline = '2026-09-29T10:56:41.980Z';
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          holdExpiresAt: deadline,
          holdSource: 'bind',
          paymentMethod: 'bitcoin',
          paykitRequestState: 'awaiting_seller_confirmation',
          paykitDeliveryState: 'delivered',
          paykitSellerConfirmationDeadline: deadline,
          paykitTotalSats: 1_303,
          merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
          bitcoinPayable: { amountMinor: 1_303, currency: 'SAT', exponent: 0 },
          subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
          shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
          total: { amountMinor: 1_303, currency: 'BTC', exponent: 8 },
        })}
        payment={createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' })}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('bitcoin-payment-seen')).toHaveTextContent(
      "Payment seen — waiting for confirmation. You don't need to do anything else.",
    );
    expect(screen.getByTestId('bitcoin-seller-confirms-by')).toHaveTextContent(
      `Seller confirms by Sep 29, 2026, 10:56 AM.`,
    );
    expect(screen.queryByText(/Open Bitkit to (?:approve and )?pay/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pay exactly/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pay by/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Awaiting payment · Item reserved/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Need help?' })).not.toBeInTheDocument();
  });

  describe('Bitcoin payment after broadcast', () => {
    const DEADLINE = '2026-09-29T10:56:41.980Z';
    const bitcoinAmounts = {
      merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
      subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
      shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
    } as const;

    const renderBitcoin = ({
      requestState,
      isBuyer = true,
      confirmations = 0,
      sats = 1_303,
      createdAt,
    }: {
      requestState: 'pending' | 'detected' | 'awaiting_seller_confirmation';
      isBuyer?: boolean;
      confirmations?: number;
      sats?: number;
      createdAt?: string;
    }) =>
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment', {
            ...(createdAt ? { createdAt } : {}),
            holdExpiresAt: DEADLINE,
            holdSource: 'bind',
            paymentMethod: 'bitcoin',
            paykitRequestState: requestState,
            paykitDeliveryState: 'delivered',
            paykitSellerConfirmationDeadline: requestState === 'pending' ? null : DEADLINE,
            paykitTotalSats: sats,
            bitcoinPayable: { amountMinor: sats, currency: 'SAT', exponent: 0 },
            total: { amountMinor: sats, currency: 'BTC', exponent: 8 },
            ...bitcoinAmounts,
          })}
          payment={createPaymentFixture('awaiting_entitlement', { adapter: 'paykit', confirmations })}
          isBuyer={isBuyer}
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date('2026-09-28T11:00:00.000Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('labels the payment seen, not awaiting payment, once the service has seen the transaction', () => {
      renderBitcoin({ requestState: 'awaiting_seller_confirmation' });
      const card = screen.getByText('Payment seen');
      expect(card).toBeInTheDocument();
      expect(screen.queryByText('Awaiting payment')).not.toBeInTheDocument();
      expect(screen.queryByText(/Open Bitkit to (?:approve and )?pay/)).not.toBeInTheDocument();
    });

    it('labels a chain-confirmed payment that is waiting on the seller', () => {
      renderBitcoin({ requestState: 'awaiting_seller_confirmation', confirmations: 1 });
      expect(screen.getByText('Confirmed on-chain')).toBeInTheDocument();
      expect(screen.queryByText('Awaiting payment')).not.toBeInTheDocument();
    });

    it('keeps the sent instruction concise and expands recovery guidance on request', () => {
      renderBitcoin({ requestState: 'pending', sats: 1_255 });
      expect(screen.getByText('Awaiting payment')).toBeInTheDocument();
      expect(screen.queryByText('Payment seen')).not.toBeInTheDocument();
      expect(screen.getByTestId('paykit-delivery-status')).toHaveTextContent(
        `Payment request sent. Open Bitkit to approve and pay by Sep 29, 2026, 10:56 AM.`,
      );
      const help = screen.getByRole('button', { name: 'Need help?' });
      expect(help).toHaveAttribute('aria-expanded', 'false');
      expect(help.closest('[data-surface="marketplace-payment-status-card"]')).toBeNull();
      expect(screen.queryByText(/After you pay/)).not.toBeInTheDocument();
      fireEvent.click(help);
      expect(help).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText(/After you pay/)).toHaveTextContent(
        'After you pay, this page updates automatically. Let any pending payment finish, or resolve it in your wallet, before ordering again.',
      );
      expect(screen.getByTestId('paykit-seller-contact')).toBeVisible();
      fireEvent.click(help);
      expect(help).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByText(/After you pay/)).not.toBeInTheDocument();
    });

    it('shows the 60s stall prompt derived from order creation time on awaiting Bitcoin orders', () => {
      const createdAt = '2026-09-28T11:00:00.000Z';
      vi.setSystemTime(new Date(createdAt));
      renderBitcoin({ requestState: 'pending', sats: 1_255, createdAt });

      expect(screen.getByTestId('paykit-seller-contact')).toBeVisible();
      expect(screen.getByTestId('paykit-awaiting-stalled')).toBeEmptyDOMElement();

      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByTestId('paykit-awaiting-stalled')).toHaveTextContent(
        'This purchase is still pending. Check Bitkit.',
      );
    });

    it('states the 24-hour hold and counts it down as H:MM:SS', () => {
      renderBitcoin({ requestState: 'awaiting_seller_confirmation' });
      expect(screen.getByTestId('bitcoin-seen-hold-copy')).toHaveTextContent(
        'Your payment was seen, so the item is held for you for up to 24 hours while the seller confirms it.',
      );
      expect(screen.getByTestId('bitcoin-seller-confirms-by')).toHaveTextContent(
        `Seller confirms by Sep 29, 2026, 10:56 AM.`,
      );
      expect(screen.getByTestId('bitcoin-hold-countdown')).toHaveTextContent('23:56:41 left');

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId('bitcoin-hold-countdown')).toHaveTextContent('23:56:40 left');

      act(() => {
        vi.advanceTimersByTime(59 * 1000);
      });
      expect(screen.getByTestId('bitcoin-hold-countdown')).toHaveTextContent('23:55:41 left');
    });

    it('keeps H:MM:SS under one hour', () => {
      vi.setSystemTime(new Date('2026-09-29T10:56:40.000Z'));
      renderBitcoin({ requestState: 'awaiting_seller_confirmation' });
      expect(screen.getByTestId('bitcoin-hold-countdown')).toHaveTextContent('0:00:01 left');
    });

    it('drops the countdown once the confirmation window has ended', () => {
      vi.setSystemTime(new Date('2026-09-29T11:00:00.000Z'));
      renderBitcoin({ requestState: 'awaiting_seller_confirmation' });
      expect(screen.queryByTestId('bitcoin-hold-countdown')).not.toBeInTheDocument();
      expect(screen.getByTestId('bitcoin-seller-confirms-by')).toHaveTextContent(
        `Seller confirms by Sep 29, 2026, 10:56 AM.`,
      );
    });

    it('explains the payment code to the buyer beside the breakdown', () => {
      renderBitcoin({ requestState: 'pending', sats: 1_255 });
      expect(screen.getByTestId('bitcoin-amount-due')).toHaveTextContent('₿1,255');
      expect(
        within(screen.getByRole('table', { name: 'Bitcoin payment breakdown' }))
          .getAllByRole('row')
          .map((row) => row.textContent),
      ).toEqual(['Items₿1,000', 'Shipping₿0', 'Payment code*₿255', 'Total₿1,255']);
      expect(screen.getByTestId('bitcoin-payment-code-explanation')).toHaveTextContent(
        '*The payment code helps the seller match your payment.',
      );
      expect(screen.getByTestId('bitcoin-payment-code-explanation')).not.toHaveTextContent(/Pay by|restocks/);
      expect(screen.getAllByText(/pay by/i)).toHaveLength(1);
    });

    it('keeps the payment-code explanation off the seller view', () => {
      renderBitcoin({ requestState: 'pending', isBuyer: false, sats: 1_255 });
      expect(screen.getByTestId('bitcoin-amount-breakdown')).toBeInTheDocument();
      expect(screen.queryByTestId('bitcoin-payment-code-explanation')).not.toBeInTheDocument();
    });
  });

  it('tells the buyer a confirmed payment in review is with the seller', () => {
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          paymentMethod: 'bitcoin',
          paykitRequestState: 'confirmed',
          paykitDeliveryState: 'delivered',
        })}
        payment={createPaymentFixture('manual_review', { adapter: 'paykit', reviewReason: 'late_settlement' })}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(
      'Payment confirmed on-chain. The seller is reviewing it.',
    );
    expect(screen.queryByText(/Open Bitkit to (?:approve and )?pay/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pay exactly/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pay by/)).not.toBeInTheDocument();
  });

  it('does not call a review the seller-confirmation window sent with 0 confirmations confirmed on-chain', () => {
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          paymentMethod: 'bitcoin',
          paykitRequestState: 'confirmed',
          paykitDeliveryState: 'delivered',
        })}
        payment={createPaymentFixture('manual_review', { adapter: 'paykit', reviewReason: null, confirmations: 0 })}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(
      'Payment received — the seller is reviewing it.',
    );
    expect(screen.queryByText(/on-chain/)).not.toBeInTheDocument();
  });

  it('does not call an unconfirmed manual review a chain confirmation', () => {
    auth.currentUserPubky = 'b'.repeat(52);
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          holdExpiresAt: '2026-09-29T10:56:41.980Z',
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
          paykitDeliveryState: 'delivered',
        })}
        payment={createPaymentFixture('manual_review', { adapter: 'paykit', confirmations: 0 })}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(
      'Payment received — the seller is reviewing it.',
    );
    expect(screen.queryByText(/confirmed on-chain/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Open Bitkit to (?:approve and )?pay/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pay by/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Awaiting payment · Item reserved/)).not.toBeInTheDocument();
    expect(screen.queryByText('Resolve Bitcoin payment review')).not.toBeInTheDocument();
  });

  it('asks the buyer to check Bitkit first, then add the seller as a contact, when delivery could not be confirmed', () => {
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          holdExpiresAt: '2026-08-20T21:15:00.000Z',
          holdSource: 'bind',
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
          paykitDeliveryState: 'failed',
        })}
        payment={createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' })}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(screen.getByTestId('paykit-delivery-failed')).toHaveTextContent(
      "We couldn't confirm the payment request reached Bitkit. Check Bitkit, or cancel this checkout to try again.",
    );
    expect(screen.getByTestId('paykit-seller-contact')).toBeInTheDocument();
    expect(screen.getByTestId('paykit-delivery-failed')).not.toHaveTextContent(
      /didn.t receive|did not receive|never (reached|arrived|delivered)/i,
    );
    expect(screen.queryByText(/Payment request sent/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('paykit-delivery-status')).not.toBeInTheDocument();
  });

  it('puts the checkout action right next to the unconfirmed-delivery copy, else under the request status', () => {
    const renderBound = (paykitDeliveryState: string) =>
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment', {
            holdExpiresAt: '2026-08-20T21:15:00.000Z',
            holdSource: 'bind',
            paymentMethod: 'bitcoin',
            paykitRequestState: 'pending',
            paykitDeliveryState,
          })}
          payment={createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' })}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
          checkoutActions={<button type="button">Cancel checkout</button>}
        />,
      );

    const { unmount } = renderBound('failed');
    const failed = screen.getByTestId('paykit-delivery-failed');
    expect(failed).toHaveTextContent('cancel this checkout to try again.');
    expect(failed.parentElement).toContainElement(screen.getByRole('button', { name: 'Cancel checkout' }));
    unmount();

    for (const state of ['pending', 'delivered']) {
      const { unmount: next } = renderBound(state);
      expect(screen.getByRole('button', { name: 'Cancel checkout' })).toBeInTheDocument();
      expect(screen.queryByTestId('paykit-delivery-failed')).not.toBeInTheDocument();
      next();
    }
  });

  it.each([
    ['a seen payment (detected)', 'pending_payment', { paykitRequestState: 'detected' }, 'awaiting_entitlement', true],
    [
      'a seen payment (awaiting the seller)',
      'pending_payment',
      { paykitRequestState: 'awaiting_seller_confirmation' },
      'awaiting_entitlement',
      true,
    ],
    ['a payment in review', 'pending_payment', { paykitRequestState: 'pending' }, 'manual_review', true],
    ['an elapsed checkout', 'cancelled', { cancellationReason: 'payment window elapsed' }, 'expired', true],
    ['a seller viewing the order', 'pending_payment', { paykitRequestState: 'pending' }, 'awaiting_entitlement', false],
    ['a paid order', 'paid', { paykitRequestState: 'confirmed' }, 'confirmed', true],
  ] as const)(
    'offers no checkout action beside the unconfirmed-delivery copy for %s, even when one is passed',
    (_label, orderState, overrides, paymentState, isBuyer) => {
      const payment = createPaymentFixture(paymentState, { adapter: 'paykit' });
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture(orderState, {
            paymentId: payment.id,
            holdExpiresAt: '2026-08-20T21:15:00.000Z',
            holdSource: 'bind',
            paymentMethod: 'bitcoin',
            paykitDeliveryState: 'failed',
            paykitSellerConfirmationDeadline: '2026-08-20T21:15:00.000Z',
            ...overrides,
          })}
          payment={payment}
          isBuyer={isBuyer}
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
          checkoutActions={<button type="button">Cancel checkout</button>}
        />,
      );

      expect(screen.queryByRole('button', { name: 'Cancel checkout' })).not.toBeInTheDocument();
    },
  );

  it.each(['awaiting_seller_confirmation', 'detected'] as const)(
    'still shows a seen payment when the delivery state reads failed (%s), since detection never depends on delivery',
    (paykitRequestState) => {
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment', {
            holdExpiresAt: '2026-08-20T21:15:00.000Z',
            holdSource: 'bind',
            paymentMethod: 'bitcoin',
            paykitRequestState,
            paykitDeliveryState: 'failed',
            paykitSellerConfirmationDeadline: '2026-08-20T21:15:00.000Z',
          })}
          payment={createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' })}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

      expect(screen.getByTestId('bitcoin-payment-seen')).toBeInTheDocument();
      expect(screen.getByTestId('bitcoin-seen-hold-copy')).toBeInTheDocument();
      expect(screen.queryByTestId('paykit-delivery-failed')).not.toBeInTheDocument();
    },
  );

  describe('a checkout the buyer cancelled (#432)', () => {
    const renderCancelled = (cancellationReason: string, isBuyer: boolean) => {
      const payment = createPaymentFixture('expired', { adapter: 'paykit' });
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('cancelled', { paymentId: payment.id, cancellationReason })}
          payment={payment}
          isBuyer={isBuyer}
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );
    };

    it('tells the buyer they cancelled it, not that the window elapsed', () => {
      renderCancelled('Changed my mind', true);

      expect(screen.getByTestId('buyer-cancelled-note')).toHaveTextContent(
        'You cancelled this checkout before paying.',
      );
      expect(screen.queryByText(/payment window elapsed/i)).toBeNull();
    });

    it('says nothing about the payment window ending when the request was not confirmed', () => {
      const payment = createPaymentFixture('expired', { adapter: 'paykit' });
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('cancelled', {
            paymentId: payment.id,
            cancellationReason: 'Changed my mind',
            paymentMethod: 'bitcoin',
            paykitDeliveryState: 'pending',
          })}
          payment={payment}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

      expect(screen.getByTestId('buyer-cancelled-note')).toBeInTheDocument();
      expect(screen.queryByTestId('paykit-delivery-failed')).toBeNull();
    });

    it('tells the seller the buyer cancelled it', () => {
      renderCancelled('Changed my mind', false);

      expect(screen.getByTestId('buyer-cancelled-note')).toHaveTextContent(
        'The buyer cancelled this checkout before paying.',
      );
      expect(screen.queryByText(/payment window elapsed/i)).toBeNull();
    });

    it('does not say the buyer cancelled a checkout the seller closed after review', () => {
      renderCancelled('closed after manual review', false);

      expect(screen.queryByTestId('buyer-cancelled-note')).toBeNull();
    });

    it('keeps the elapsed text when the service cancelled it', () => {
      renderCancelled('payment window elapsed', true);

      expect(screen.queryByTestId('buyer-cancelled-note')).toBeNull();
      expect(screen.getByText(/payment window elapsed/i)).toBeInTheDocument();
    });
  });

  it('tells the buyer of an elapsed Bitcoin checkout not to pay a request it could not confirm, and says nothing when delivery is confirmed', () => {
    const payment = createPaymentFixture('expired', { adapter: 'paykit' });
    const { unmount } = render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('cancelled', {
          paymentId: payment.id,
          cancellationReason: 'payment window elapsed',
          paymentMethod: 'bitcoin',
          paykitDeliveryState: 'pending',
        })}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(screen.getByTestId('paykit-delivery-failed')).toHaveTextContent(
      "We couldn't confirm the payment request reached Bitkit in time. If you see it in Bitkit, don't pay it. Start a new checkout.",
    );
    expect(screen.getByTestId('paykit-delivery-failed')).not.toHaveTextContent(/try again|check Bitkit for it/i);
    unmount();
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('cancelled', {
          paymentId: payment.id,
          cancellationReason: 'payment window elapsed',
          paymentMethod: 'bitcoin',
          paykitDeliveryState: 'delivered',
        })}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(screen.queryByTestId('paykit-delivery-failed')).not.toBeInTheDocument();
  });

  it.each(['manual_review', 'confirmed'] as const)(
    'shows no unconfirmed-delivery copy on an elapsed Bitcoin checkout whose payment was seen (%s)',
    (paymentState) => {
      const payment = createPaymentFixture(paymentState, { adapter: 'paykit' });
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('cancelled', {
            paymentId: payment.id,
            cancellationReason: 'payment window elapsed',
            paymentMethod: 'bitcoin',
            paykitDeliveryState: 'failed',
          })}
          payment={payment}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

      expect(screen.queryByTestId('paykit-delivery-failed')).not.toBeInTheDocument();
      expect(screen.queryByText(/don't pay it/)).not.toBeInTheDocument();
    },
  );

  it('renders late-completion copy for buyer and seller', () => {
    const payment = createPaymentFixture('confirmed');
    const { rerender } = render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('paid', {
          paymentId: payment.id,
          cancellationReason: 'payment window elapsed',
        })}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(screen.getByText(CHECKOUT_HOLD_COPY.lateCompleteBuyer)).toBeInTheDocument();

    rerender(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('paid', {
          paymentId: payment.id,
          cancellationReason: 'payment window elapsed',
        })}
        payment={payment}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );
    expect(screen.getByText(CHECKOUT_HOLD_COPY.lateCompleteSeller)).toBeInTheDocument();
  });

  it('renders refund_required copy for the buyer without seller bitcoin instructions', () => {
    auth.currentUserPubky = 'b'.repeat(52);
    const payment = createPaymentFixture('manual_review', {
      adapter: 'paykit',
      reviewReason: 'refund_required',
    });
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('cancelled', {
          paymentId: payment.id,
          paymentMethod: 'bitcoin',
          cancellationReason: 'payment window elapsed',
        })}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByText(CHECKOUT_HOLD_COPY.refundRequiredBuyer)).toBeInTheDocument();
    expect(screen.queryByText(CHECKOUT_HOLD_COPY.refundRequiredBitcoinSeller)).not.toBeInTheDocument();
    expect(screen.queryByText('Resolve Bitcoin payment review')).not.toBeInTheDocument();
  });

  it('renders refund_required copy and hides Paid for the seller', () => {
    const payment = createPaymentFixture('manual_review', {
      adapter: 'paykit',
      reviewReason: 'refund_required',
    });
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('cancelled', {
          paymentId: payment.id,
          paymentMethod: 'bitcoin',
          cancellationReason: 'payment window elapsed',
        })}
        payment={payment}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByText(CHECKOUT_HOLD_COPY.refundRequiredBitcoinSeller)).toBeInTheDocument();
    expect(screen.queryByText(CHECKOUT_HOLD_COPY.refundRequiredBuyer)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Outcome')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Paid' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Refunded' })).toBeInTheDocument();
  });

  it('shows the exact bitcoin amount as items + shipping + payment code', () => {
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('pending_payment', {
          paymentId: payment.id,
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
          paykitTotalSats: 1_255,
          merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
          bitcoinPayable: { amountMinor: 1_255, currency: 'SAT', exponent: 0 },
          subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
          shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
          total: { amountMinor: 1_255, currency: 'BTC', exponent: 8 },
        })}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByTestId('bitcoin-amount-due')).toHaveTextContent('₿1,255');
    expect(
      within(screen.getByRole('table', { name: 'Bitcoin payment breakdown' }))
        .getAllByRole('row')
        .map((row) => row.textContent),
    ).toEqual(['Items₿1,000', 'Shipping₿0', 'Payment code*₿255', 'Total₿1,255']);
  });

  it('renders elapsed copy instead of the generic expired explanation', () => {
    const payment = createPaymentFixture('expired');
    render(
      <MarketplacePaymentStatusCard
        order={createOrderFixture('cancelled', {
          paymentId: payment.id,
          cancellationReason: 'payment window elapsed',
        })}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />,
    );

    expect(screen.getByText(CHECKOUT_HOLD_COPY.expiredNoLateMoney)).toBeInTheDocument();
    expect(screen.queryByText(/reconciled manually/)).not.toBeInTheDocument();
  });

  it('asks a Bitcoin buyer to settle a pending payment after the window elapsed, and nobody else', () => {
    const payment = createPaymentFixture('expired');
    const elapsed = (paymentMethod: 'bitcoin' | 'paypal') =>
      createOrderFixture('cancelled', {
        paymentId: payment.id,
        paymentMethod,
        cancellationReason: 'payment window elapsed',
      });
    const card = (paymentMethod: 'bitcoin' | 'paypal', isBuyer: boolean) => (
      <MarketplacePaymentStatusCard
        order={elapsed(paymentMethod)}
        payment={payment}
        isBuyer={isBuyer}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />
    );

    const { rerender } = render(card('bitcoin', true));
    expect(screen.getByText(CHECKOUT_HOLD_COPY.expiredNoLateMoney)).toBeInTheDocument();
    expect(screen.getByTestId('bitcoin-pending-payment-note')).toHaveTextContent(
      CHECKOUT_HOLD_COPY.pendingBitcoinPaymentBuyer,
    );

    rerender(card('paypal', true));
    expect(screen.getByText(CHECKOUT_HOLD_COPY.expiredNoLateMoney)).toBeInTheDocument();
    expect(screen.queryByTestId('bitcoin-pending-payment-note')).not.toBeInTheDocument();

    rerender(card('bitcoin', false));
    expect(screen.queryByTestId('bitcoin-pending-payment-note')).not.toBeInTheDocument();
  });

  describe('paid Bitcoin order', () => {
    const renderPaid = ({
      isBuyer = true,
      payment = {},
      order = {},
    }: {
      isBuyer?: boolean;
      payment?: Parameters<typeof createPaymentFixture>[1];
      order?: Parameters<typeof createOrderFixture>[1];
    }) => {
      const paid = createPaymentFixture('confirmed', { adapter: 'paykit', confirmations: 0, ...payment });
      return render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('paid', {
            paymentId: paid.id,
            paymentMethod: 'bitcoin',
            paykitRequestState: 'confirmed',
            paykitDeliveryState: 'delivered',
            ...order,
          })}
          payment={paid}
          isBuyer={isBuyer}
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );
    };

    it('names the seller, not the chain, when the seller confirmed at 0 confirmations', () => {
      renderPaid({});
      expect(screen.getByText('Seller confirmed payment')).toBeInTheDocument();
      expect(screen.getByTestId('bitcoin-seller-confirmed-before-chain')).toHaveTextContent(
        'The seller confirmed they received your payment before the marketplace saw an on-chain confirmation. Your wallet shows when the transaction confirms.',
      );
      expect(screen.queryByText('Payment confirmed')).not.toBeInTheDocument();
      expect(screen.queryByText(/Confirmed on-chain/)).not.toBeInTheDocument();
      expect(screen.queryByTestId('bitcoin-on-chain-badge')).not.toBeInTheDocument();
    });

    it('tells the seller they confirmed before the chain did', () => {
      renderPaid({ isBuyer: false });
      expect(screen.getByText('Seller confirmed payment')).toBeInTheDocument();
      expect(screen.getByTestId('bitcoin-seller-confirmed-before-chain')).toHaveTextContent(
        'You confirmed this payment before the marketplace saw an on-chain confirmation.',
      );
    });

    it('shows the on-chain state as its own badge once a confirmation was recorded', () => {
      renderPaid({ payment: { confirmations: 1 } });
      expect(screen.getByText('Seller confirmed payment')).toBeInTheDocument();
      expect(screen.getByTestId('bitcoin-on-chain-badge')).toHaveTextContent('Confirmed on-chain');
      expect(screen.queryByTestId('bitcoin-seller-confirmed-before-chain')).not.toBeInTheDocument();
    });

    it('counts a resolved late settlement as on-chain even with 0 recorded confirmations', () => {
      renderPaid({ payment: { reviewReason: 'late_settlement', resolutionOutcome: 'paid' } });
      expect(screen.getByText('Seller confirmed payment')).toBeInTheDocument();
      expect(screen.getByTestId('bitcoin-on-chain-badge')).toHaveTextContent('Confirmed on-chain');
    });

    it('does not credit the seller for late money that completed the order on its own', () => {
      renderPaid({ order: { cancellationReason: 'payment window elapsed' } });
      expect(screen.getByText('Confirmed on-chain')).toBeInTheDocument();
      expect(screen.queryByText('Seller confirmed payment')).not.toBeInTheDocument();
      expect(screen.getByText(CHECKOUT_HOLD_COPY.lateCompleteBuyer)).toBeInTheDocument();
    });

    it('keeps the generic label on a paid PayPal order', () => {
      renderPaid({
        payment: { adapter: 'paypal' },
        order: { paymentMethod: 'paypal', paykitRequestState: null, fiatVerification: 'seller-attested' },
      });
      expect(screen.getByText('Payment confirmed')).toBeInTheDocument();
      expect(screen.queryByText('Seller confirmed payment')).not.toBeInTheDocument();
    });
  });

  describe('seller confirm-by time', () => {
    const DEADLINE = '2026-10-02T09:28:10.186Z';

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date('2026-10-01T09:28:30.000Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const renderSellerReview = () => {
      const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });
      return render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('pending_payment', {
            paymentId: payment.id,
            paymentMethod: 'bitcoin',
            paykitRequestState: 'awaiting_seller_confirmation',
            paykitSellerConfirmationDeadline: DEADLINE,
            paykitObservation: {
              txid: null,
              observedSats: null,
              confirmations: 0,
              amountMatched: true,
              disappeared: false,
              observedAt: '2026-10-01T09:28:54.000Z',
            },
          })}
          payment={payment}
          isBuyer={false}
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );
    };

    it('shows a readable deadline with the live countdown instead of the raw timestamp', () => {
      renderSellerReview();
      const deadline = screen.getByTestId('seller-bitcoin-confirm-deadline');
      expect(deadline).toHaveTextContent('Confirm by');
      expect(deadline).toHaveTextContent(`Oct 2, 2026, 9:28 AM · 23:59:40 left`);
      expect(screen.getByText(`Oct 1, 2026, 9:28 AM`)).toBeInTheDocument();
      expect(screen.queryByText(/2026-10-0\dT/)).not.toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(deadline).toHaveTextContent('23:59:39 left');
    });

    it('drops the countdown once the window has ended', () => {
      vi.setSystemTime(new Date('2026-10-02T10:00:00.000Z'));
      renderSellerReview();
      const deadline = screen.getByTestId('seller-bitcoin-confirm-deadline');
      expect(deadline).toHaveTextContent(`Oct 2, 2026, 9:28 AM`);
      expect(deadline).not.toHaveTextContent('left');
    });
  });

  describe('upstream_inconsistent manual review (#581)', () => {
    it.each([true, false])('does not promise a refund when an unverified review closes (buyer %s)', (isBuyer) => {
      const payment = createPaymentFixture('expired', {
        adapter: 'paykit',
        reviewReason: 'upstream_inconsistent',
        resolutionOutcome: 'abandoned',
        resolutionBasis: 'seller_unresponsive',
        confirmations: 0,
      });
      const order = createOrderFixture('cancelled', {
        paymentMethod: 'paykit',
        paykitRequestState: 'confirmed',
        receiptId: null,
        cancellationReason: 'payment window elapsed',
        paykitObservation: null,
      });
      render(
        <MarketplacePaymentStatusCard
          order={order}
          payment={payment}
          isBuyer={isBuyer}
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );
      const copy = screen.getByTestId('payment-review-abandoned');
      expect(copy).toHaveTextContent(/seven days/i);
      expect(copy).toHaveTextContent(/could not confirm|couldn't confirm/i);
      expect(copy).not.toHaveTextContent(/payment arrived|owes|return it|record the refund/i);
    });

    it.each([
      ['bitcoin' as const, true],
      ['bitcoin' as const, false],
      ['paykit' as const, true],
      ['paykit' as const, false],
    ])('shows accurate under-review copy with no settlement assumed for %s (%s buyer)', (paymentMethod, isBuyer) => {
      const payment = createPaymentFixture('manual_review', {
        adapter: 'paykit',
        reviewReason: 'upstream_inconsistent',
        confirmations: 0,
      });
      auth.currentUserPubky = isBuyer ? payment.buyerPubky : payment.sellerPubky;
      render(
        <MarketplacePaymentStatusCard
          order={createOrderFixture('cancelled', {
            paymentId: payment.id,
            paymentMethod,
            paykitRequestState: null,
            receiptId: null,
          })}
          payment={payment}
          isBuyer={isBuyer}
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
        />,
      );

      const copy = screen.getByTestId('payment-manual-review-copy');
      expect(copy).toHaveTextContent(/inconsistent/i);
      expect(copy).toHaveTextContent(isBuyer ? /seller will check/i : /check your wallet/i);
      expect(copy).not.toHaveTextContent(/operator/i);
      expect(copy).not.toHaveTextContent(/A verified event arrived/);
      const resolution = screen.queryByRole('combobox', { name: /outcome/i });
      if (isBuyer) expect(resolution).not.toBeInTheDocument();
      else {
        expect(resolution).toBeInTheDocument();
        expect(copy).toHaveTextContent(/No funds are held by this marketplace\./);
      }
    });
  });
});
