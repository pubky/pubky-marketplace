import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMarketplaceOrderPayment } from '@/hooks/useMarketplaceOrderPayment/useMarketplaceOrderPayment';
import { APPROVE_IN_BITKIT_FALLBACK_COPY, CHECKOUT_HOLD_COPY } from '@/libs/commerce/checkout-hold';
import type { PaymentMethodKind } from '@/libs/commerce/payment-methods';
import type { PaymentAsset } from '@/libs/commerce/payment-options';
import {
  USDT_BUYER_PHASE_COPY,
  USDT_FINALITY_EXPECTATION_COPY,
  USDT_FUNDS_HINT,
  USDT_RECHECKING_NEXT_STEP_COPY,
  USDT_SELLER_PHASE_COPY,
  USDT_SELLER_REVIEW_COPY,
  USDT_WALLET_HINT,
} from '@/libs/commerce/usdt-buyer-status';
import { installTranslatorDomGuard, uninstallTranslatorDomGuard } from '@/libs/dom/translator-dom-guard';
import { createOrderFixture, createPaymentFixture } from '@/test/fixtures/commerce/orders';
import { createUsdtOrderFixture, USDT_ORDER_FIELDS, type UsdtOrderPhase } from '@/test/fixtures/commerce/usdt-orders';
import { setupFixedDateLocale } from '@/test-utils/date-locale';
import { translateTextNodes } from '@/test-utils/page-translator';
import { MarketplacePaymentStatusCard } from './MarketplacePaymentStatusCard';

setupFixedDateLocale('en-US');

const auth = vi.hoisted(() => ({ currentUserPubky: 'b'.repeat(52) }));
const methodPayment = vi.hoisted(() => ({
  bind: vi.fn(),
  availableMethods: null as PaymentMethodKind[] | null,
  paykitAssets: [] as PaymentAsset[],
}));

const runtime = vi.hoisted(() => ({ paykitServerApi: 'fork' as 'fork' | 'upstream' }));
vi.mock('@/libs/runtime-config/runtime-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/libs/runtime-config/runtime-config')>();
  return { ...actual, getDeployEnv: () => 'production', getPaykitServerApi: () => runtime.paykitServerApi };
});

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
  useMarketplaceOrderPayment: vi.fn(),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getOrFetchListingIfFound: vi.fn(async () => ({ digitalLock: null })),
    executeMarketplaceCommand: vi.fn(async () => ({ ok: true })),
  },
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string }) => unknown) =>
    selector({ currentUserPubky: auth.currentUserPubky }),
}));

function renderCard(
  order: ReturnType<typeof createUsdtOrderFixture>['order'],
  payment: ReturnType<typeof createUsdtOrderFixture>['payment'],
  isBuyer: boolean,
) {
  auth.currentUserPubky = isBuyer ? order.buyerPubky : order.sellerPubky;
  return render(
    <MarketplacePaymentStatusCard
      order={order}
      payment={payment}
      isBuyer={isBuyer}
      adapterMode="transaction-service"
      advancePayment={async () => false}
      onPaymentChanged={() => {}}
    />,
  );
}

function renderPhase(phase: UsdtOrderPhase, isBuyer: boolean) {
  const { order, payment } = createUsdtOrderFixture(phase);
  return renderCard(order, payment, isBuyer);
}

beforeEach(() => {
  // A minute after the fixtures' orders were created: their holds and approval times are still ahead.
  vi.setSystemTime(new Date('2026-08-20T20:47:00.000Z'));
  runtime.paykitServerApi = 'fork';
  methodPayment.bind.mockReset();
  methodPayment.availableMethods = null;
  methodPayment.paykitAssets = [];
  vi.mocked(useMarketplaceOrderPayment).mockImplementation(() => ({
    availableMethods: methodPayment.availableMethods,
    paykitAssets: methodPayment.paykitAssets,
    bitcoinOfferUnavailable: false,
    paykitOutage: false,
    configError: null,
    deliveryAddress: null,
    pendingAction: null,
    bind: methodPayment.bind,
    markPaid: vi.fn(),
    confirmReceived: vi.fn(),
  }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('MarketplacePaymentStatusCard — USDT orders', () => {
  it('removes the translated USDT payment instruction when delivery fails', () => {
    const { order, payment } = createUsdtOrderFixture('awaiting');
    const card = (delivery: 'pending' | 'failed') => (
      <MarketplacePaymentStatusCard
        order={{ ...order, paykitDeliveryState: delivery }}
        payment={payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />
    );
    installTranslatorDomGuard();
    try {
      const { container, rerender } = render(card('pending'));
      translateTextNodes(screen.getByTestId('usdt-awaiting-status'));
      rerender(card('failed'));
      expect(screen.getByTestId('paykit-delivery-failed')).toBeVisible();
      expect(container).not.toHaveTextContent(USDT_BUYER_PHASE_COPY.awaiting);
    } finally {
      uninstallTranslatorDomGuard();
    }
  });

  it('shows a bound unpaid USDT order with the exact amount, the network and the Bitkit hints', () => {
    const { container } = renderPhase('awaiting', true);

    expect(screen.getByText('USDT')).toBeInTheDocument();
    expect(screen.getByTestId('usdt-amount-due')).toHaveTextContent('Pay exactly 137.000000 USDT');
    expect(screen.getByTestId('usdt-network')).toHaveTextContent('USDT0 on Arbitrum One');
    expect(screen.getByTestId('usdt-awaiting-status')).toHaveTextContent(USDT_BUYER_PHASE_COPY.awaiting);
    expect(screen.getByTestId('usdt-wallet-hint')).toHaveTextContent(`${USDT_WALLET_HINT} ${USDT_FUNDS_HINT}`);
    expect(container).not.toHaveTextContent(/Bitcoin|₿|sats/);
    expect(screen.queryByTestId('bitcoin-amount-breakdown')).not.toBeInTheDocument();
  });

  it('tells the buyer of an unpaid USDT order when to approve in Bitkit and that shipping waits for finality', () => {
    const { order, payment } = createUsdtOrderFixture('awaiting', { createdAt: '2026-08-20T20:46:00.000Z' });
    renderCard(order, payment, true);

    expect(screen.getByTestId('usdt-accept-by')).toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:00 PM.');
    expect(screen.getByTestId('usdt-finality-note')).toHaveTextContent(
      'The seller ships once Arbitrum finalizes your payment, usually in about 15–20 minutes.',
    );
    expect(screen.getByTestId('usdt-finality-note')).toHaveTextContent(USDT_FINALITY_EXPECTATION_COPY);
  });

  it('names the approval deadline of the upstream Paykit server until two minutes are left', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-08-20T21:11:58.000Z'));
      runtime.paykitServerApi = 'upstream';
      const { order, payment } = createUsdtOrderFixture('awaiting', {
        createdAt: '2026-08-20T20:46:00.000Z',
        paykitExpiresAt: '2026-08-20T21:14:00.000Z',
      });
      renderCard(order, payment, true);

      expect(screen.getByTestId('usdt-accept-by')).toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:13 PM.');

      act(() => vi.advanceTimersByTime(3_000));
      expect(screen.getByTestId('usdt-accept-by')).toHaveTextContent(APPROVE_IN_BITKIT_FALLBACK_COPY);
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for the approval until the payment deadline, and for none after it', () => {
    vi.useFakeTimers();
    try {
      // A window of one minute that began a minute after the order was created.
      vi.setSystemTime(new Date('2026-08-20T21:13:00.000Z'));
      runtime.paykitServerApi = 'upstream';
      const { order, payment } = createUsdtOrderFixture('awaiting', {
        createdAt: '2026-08-20T21:12:00.000Z',
        paykitExpiresAt: '2026-08-20T21:14:00.000Z',
      });
      const { container } = renderCard(order, payment, true);
      expect(screen.getByTestId('usdt-accept-by')).toHaveTextContent(APPROVE_IN_BITKIT_FALLBACK_COPY);

      act(() => vi.advanceTimersByTime(58_000));
      expect(screen.getByTestId('usdt-accept-by')).toHaveTextContent(APPROVE_IN_BITKIT_FALLBACK_COPY);
      expect(screen.getByTestId('usdt-amount-due')).toHaveTextContent('Pay exactly 137.000000 USDT');
      expect(container).toHaveTextContent('Pay by Aug 20, 2026, 9:15 PM. If the window ends, the item restocks.');
      expect(screen.getByTestId('usdt-wallet-hint')).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(3_000));

      expect(screen.queryByTestId('usdt-accept-by')).not.toBeInTheDocument();
      expect(screen.queryByTestId('usdt-wallet-hint')).not.toBeInTheDocument();
      expect(container).toHaveTextContent('If the window ends, the item restocks.');
      expect(container).toHaveTextContent('Order total 137.000000 USDT');
      expect(container).not.toHaveTextContent(/approve|pay by|pay exactly/i);
      expect(screen.getByTestId('usdt-awaiting-status')).toHaveTextContent(USDT_BUYER_PHASE_COPY.awaiting);
      expect(screen.getByTestId('usdt-payment-awaiting')).toHaveTextContent(
        'If a payment is still pending in Bitkit, another wallet or another device, let it finish or resolve it before you order again.',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops asking for the approval at the end the order names', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-08-20T21:12:58.000Z'));
      runtime.paykitServerApi = 'upstream';
      const { order, payment } = createUsdtOrderFixture('awaiting', {
        createdAt: '2026-08-20T20:44:00.000Z',
        paykitExpiresAt: '2026-08-20T21:14:00.000Z',
        paykitApprovalExpiresAt: '2026-08-20T21:13:00.000Z',
      });
      const { container } = renderCard(order, payment, true);
      expect(screen.getByTestId('usdt-accept-by')).toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:13 PM.');

      act(() => vi.advanceTimersByTime(3_000));

      expect(screen.getByTestId('usdt-payment-awaiting')).toHaveTextContent('If a payment is still pending in Bitkit');
      expect(container).toHaveTextContent('Order total 137.000000 USDT');
      expect(container).not.toHaveTextContent(/approve|pay by|pay exactly/i);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['delivered', null],
    ['delivered', '2026-08-20T21:16:00.000Z'],
    ['waiting_for_buyer', null],
    ['failed', null],
  ])(
    'asks for no payment once the hold is over on an open page (delivery: %s, approval end: %s)',
    (paykitDeliveryState, paykitApprovalExpiresAt) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-08-20T21:14:58.000Z'));
      const { order, payment } = createUsdtOrderFixture('awaiting', {
        createdAt: '2026-08-20T20:46:00.000Z',
        paykitDeliveryState,
        paykitApprovalExpiresAt,
      });
      const { container } = renderCard(order, payment, true);
      expect(container).toHaveTextContent('Pay exactly 137.000000 USDT');
      expect(screen.getByTestId('usdt-wallet-hint')).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(3_000));

      expect(screen.getByTestId('usdt-order-total')).toHaveTextContent('Order total 137.000000 USDT');
      expect(screen.queryByTestId('usdt-accept-by')).not.toBeInTheDocument();
      expect(screen.queryByTestId('usdt-wallet-hint')).not.toBeInTheDocument();
      expect(container).not.toHaveTextContent(/approve|pay exactly|keep bitkit open|held for you/i);
      expect(container).toHaveTextContent('Pay by Aug 20, 2026, 9:15 PM. If the window ends, the item restocks.');
      if (paykitDeliveryState === 'failed') {
        expect(screen.getByTestId('paykit-delivery-failed')).toBeInTheDocument();
      } else {
        expect(container).toHaveTextContent('If a payment is still pending in Bitkit, another wallet');
      }
    },
  );

  describe('at the payment deadline on an open page', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-08-20T21:13:58.000Z'));
    });

    afterEach(() => {
      uninstallTranslatorDomGuard();
      vi.useRealTimers();
    });

    const renderUntilDeadline = (paykitDeliveryState: string) => {
      const { order, payment } = createUsdtOrderFixture('awaiting', {
        createdAt: '2026-08-20T20:44:00.000Z',
        paykitExpiresAt: '2026-08-20T21:14:00.000Z',
        paykitDeliveryState,
      });
      return renderCard(order, payment, true);
    };

    it('drops the time to pay by and the wallet hint when the delivery failed', () => {
      const { container } = renderUntilDeadline('failed');
      expect(container).toHaveTextContent('Pay by Aug 20, 2026, 9:15 PM. If the window ends, the item restocks.');
      expect(screen.getByTestId('usdt-wallet-hint')).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(3_000));

      expect(screen.getByTestId('paykit-delivery-failed')).toBeInTheDocument();
      expect(screen.getByTestId('paykit-awaiting-stalled')).toBeEmptyDOMElement();
      expect(screen.queryByTestId('usdt-wallet-hint')).not.toBeInTheDocument();
      expect(container).toHaveTextContent('If the window ends, the item restocks.');
      expect(container).not.toHaveTextContent(/pay by/i);
    });

    it('replaces the translated instructions', () => {
      installTranslatorDomGuard();
      const { container } = renderUntilDeadline('delivered');
      translateTextNodes(screen.getByTestId('usdt-payment-summary'));
      translateTextNodes(screen.getByTestId('usdt-payment-awaiting'));
      expect(container).toHaveTextContent('PT(Approve in Bitkit soon');

      act(() => vi.advanceTimersByTime(3_000));

      expect(container).toHaveTextContent('Order total 137.000000 USDT');
      expect(container).toHaveTextContent('If the window ends, the item restocks.');
      expect(container).toHaveTextContent('If a payment is still pending in Bitkit');
      expect(container).not.toHaveTextContent(/approve|pay by|pay exactly/i);
    });
  });

  it('asks for approval only once the request can be in Bitkit', () => {
    const renderDelivery = (paykitDeliveryState: string) => {
      const { order, payment } = createUsdtOrderFixture('awaiting', { paykitDeliveryState });
      return renderCard(order, payment, true);
    };
    const { unmount } = renderDelivery('waiting_for_buyer');

    const panel = screen.getByTestId('usdt-payment-awaiting');
    expect(panel).toHaveTextContent('Waiting for Bitkit. Keep Bitkit open to receive the payment request.');
    expect(panel).toHaveTextContent('Pay by');
    expect(panel).not.toHaveTextContent(/approve/i);

    unmount();
    renderDelivery('delivered');
    expect(screen.getByTestId('usdt-accept-by')).toHaveTextContent('Approve in Bitkit');
    expect(screen.getByTestId('usdt-payment-awaiting')).not.toHaveTextContent('Waiting for Bitkit');
  });

  it('states the window the order carries, not a fixed length', () => {
    const { order, payment } = createUsdtOrderFixture('awaiting', {
      createdAt: '2026-08-20T20:46:00.000Z',
      holdExpiresAt: '2026-08-20T21:45:00.000Z',
    });
    const { container } = renderCard(order, payment, true);

    const approveBy = screen.getByTestId('usdt-accept-by');
    expect(approveBy).toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:15 PM.');
    expect(approveBy).not.toHaveTextContent(/minutes/);
    // The approval comes first, then the hold as what it is.
    expect(screen.getByTestId('usdt-payment-awaiting').firstElementChild).toBe(approveBy);
    expect(approveBy.nextElementSibling).toHaveTextContent(
      /^The item is held for you until Aug 20, 2026, 9:45 PM\. If the window ends, the item restocks\.$/,
    );
    expect(container).not.toHaveTextContent(/pay by/i);
  });

  it('leaves the finality note off a digital USDT order, which releases at inclusion', () => {
    const { order, payment } = createUsdtOrderFixture('awaiting', { fulfillment: 'digital' });
    renderCard(order, payment, true);

    expect(screen.queryByTestId('usdt-finality-note')).not.toBeInTheDocument();
    expect(screen.getByTestId('usdt-accept-by')).toBeInTheDocument();
  });

  it('drops the accept-by line and does not claim non-delivery when the request could not be confirmed', () => {
    const { order, payment } = createUsdtOrderFixture('awaiting', { paykitDeliveryState: 'failed' });
    renderCard(order, payment, true);

    expect(screen.getByTestId('paykit-delivery-failed')).toHaveTextContent(
      "We couldn't confirm the payment request reached Bitkit. Check Bitkit, or cancel this checkout to try again.",
    );
    expect(screen.getByTestId('paykit-seller-contact')).toBeInTheDocument();
    expect(screen.queryByTestId('usdt-accept-by')).not.toBeInTheDocument();
  });

  it.each(['pending', 'delivered'] as const)(
    'shows the seller add-contact step and 60s stall prompt when USDT delivery is %s',
    (paykitDeliveryState) => {
      vi.useFakeTimers();
      try {
        const createdAt = '2026-08-20T20:46:00.000Z';
        vi.setSystemTime(new Date(createdAt));
        const { order, payment } = createUsdtOrderFixture('awaiting', { createdAt, paykitDeliveryState });
        renderCard(order, payment, true);

        expect(screen.getByTestId('paykit-seller-contact')).toBeInTheDocument();
        expect(screen.getByTestId('paykit-awaiting-stalled')).toBeEmptyDOMElement();

        act(() => {
          vi.advanceTimersByTime(60_000);
        });
        expect(screen.getByTestId('paykit-awaiting-stalled')).toHaveTextContent(
          'This purchase is still pending. Check Bitkit.',
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(['received', 'final', 'rechecking'] as const)(
    'shows no unconfirmed-delivery copy once the USDT payment is seen (%s), even when delivery reads failed',
    (phase) => {
      const { order, payment } = createUsdtOrderFixture(phase, { paykitDeliveryState: 'failed' });
      renderCard(order, payment, true);

      expect(screen.queryByTestId('paykit-delivery-failed')).not.toBeInTheDocument();
      expect(screen.queryByTestId('usdt-payment-awaiting')).not.toBeInTheDocument();
    },
  );

  it('shows no unconfirmed-delivery copy to the seller of an unpaid USDT order', () => {
    const { order, payment } = createUsdtOrderFixture('awaiting', { paykitDeliveryState: 'failed' });
    renderCard(order, payment, false);

    expect(screen.queryByTestId('paykit-delivery-failed')).not.toBeInTheDocument();
  });

  it('tells the buyer of an elapsed USDT checkout not to pay a request it could not confirm', () => {
    const payment = createPaymentFixture('expired', { adapter: 'paykit' });
    const order = createOrderFixture('cancelled', {
      paymentId: payment.id,
      cancellationReason: 'payment window elapsed',
      ...USDT_ORDER_FIELDS,
      paykitDeliveryState: 'failed',
    });
    renderCard(order, payment, true);

    expect(screen.getByTestId('paykit-delivery-failed')).toHaveTextContent(
      "We couldn't confirm the payment request reached Bitkit in time. If you see it in Bitkit, don't pay it. Start a new checkout.",
    );
  });

  it('puts the checkout action next to the unconfirmed-delivery copy of an unpaid USDT order, else under the awaiting status', () => {
    const failed = createUsdtOrderFixture('awaiting', { paykitDeliveryState: 'failed' });
    const { unmount } = render(
      <MarketplacePaymentStatusCard
        order={failed.order}
        payment={failed.payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
        checkoutActions={<button type="button">Cancel checkout</button>}
      />,
    );
    expect(screen.getByTestId('paykit-delivery-failed').parentElement).toContainElement(
      screen.getByRole('button', { name: 'Cancel checkout' }),
    );
    unmount();

    const delivered = createUsdtOrderFixture('awaiting', { paykitDeliveryState: 'delivered' });
    render(
      <MarketplacePaymentStatusCard
        order={delivered.order}
        payment={delivered.payment}
        isBuyer
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
        checkoutActions={<button type="button">Cancel checkout</button>}
      />,
    );
    expect(screen.getByTestId('usdt-awaiting-status')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel checkout' })).toBeInTheDocument();
  });

  it.each([
    ['awaiting', 'pending', true, true],
    ['awaiting', null, true, true],
    ['awaiting', 'delivered', true, true],
    ['awaiting', 'failed', false, false],
    ['received', 'failed', true, false],
    ['final', 'failed', true, false],
    ['rechecking', 'failed', true, false],
  ] as const)(
    'for a %s USDT order whose delivery reads %s (buyer: %s), renders the passed checkout action: %s',
    (phase, paykitDeliveryState, isBuyer, shown) => {
      const { order, payment } = createUsdtOrderFixture(phase, { paykitDeliveryState });
      render(
        <MarketplacePaymentStatusCard
          order={order}
          payment={payment}
          isBuyer={isBuyer}
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
          checkoutActions={<button type="button">Cancel checkout</button>}
        />,
      );

      expect(screen.queryByRole('button', { name: 'Cancel checkout' }) !== null).toBe(shown);
    },
  );

  it('shows the seller of an unpaid USDT order neither the accept-by nor the buyer finality note', () => {
    renderPhase('awaiting', false);

    expect(screen.queryByTestId('usdt-accept-by')).not.toBeInTheDocument();
    expect(screen.queryByTestId('usdt-finality-note')).not.toBeInTheDocument();
  });

  it('keeps the seller of an unpaid USDT order informed without a pay amount', () => {
    renderPhase('awaiting', false);

    expect(screen.queryByTestId('usdt-amount-due')).not.toBeInTheDocument();
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(USDT_SELLER_PHASE_COPY.awaiting);
  });

  it('tells the buyer a payment at inclusion is received and that shipping waits for finality', () => {
    renderPhase('received', true);

    expect(screen.getByText('Payment received')).toBeInTheDocument();
    expect(screen.getByTestId('usdt-paid-as')).toHaveTextContent('$137.00, paid as 137.000000 USDT');
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(USDT_BUYER_PHASE_COPY.received);
  });

  it('tells the seller not to ship until Arbitrum finalizes the payment, and that it unlocks on its own', () => {
    renderPhase('received', false);

    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(USDT_SELLER_PHASE_COPY.received);
  });

  it.each([
    [true, USDT_BUYER_PHASE_COPY.final],
    [false, USDT_SELLER_PHASE_COPY.final],
  ])('says a final payment is confirmed (buyer: %s)', (isBuyer, copy) => {
    renderPhase('final', isBuyer);

    expect(screen.getByText('Payment confirmed')).toBeInTheDocument();
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(copy);
    expect(screen.getByTestId('usdt-paid-as')).toHaveTextContent('$137.00, paid as 137.000000 USDT');
  });

  it.each([
    [true, USDT_BUYER_PHASE_COPY.rechecking],
    [false, USDT_SELLER_PHASE_COPY.rechecking],
  ])('says a reorged payment is being re-checked and never shows it as settled (buyer: %s)', (isBuyer, copy) => {
    const { container } = renderPhase('rechecking', isBuyer);

    expect(screen.getByText('Payment being re-checked')).toBeInTheDocument();
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(copy);
    expect(screen.queryByText('Payment confirmed')).not.toBeInTheDocument();
    expect(container.querySelector('.lucide-check')).toBeNull();
  });

  it('tells the seller what to do if a re-checked payment does not come back, and not the buyer', () => {
    const { unmount } = renderPhase('rechecking', false);
    expect(screen.getByTestId('usdt-recheck-next-step')).toHaveTextContent(USDT_RECHECKING_NEXT_STEP_COPY);
    unmount();

    renderPhase('rechecking', true);
    expect(screen.queryByTestId('usdt-recheck-next-step')).not.toBeInTheDocument();
  });

  it.each(['received', 'final'] as const)('shows no re-check next step while the payment is %s', (phase) => {
    renderPhase(phase, false);

    expect(screen.queryByTestId('usdt-recheck-next-step')).not.toBeInTheDocument();
  });

  it.each([
    ['late_settlement', USDT_SELLER_REVIEW_COPY.late_settlement],
    ['amount_mismatch', USDT_SELLER_REVIEW_COPY.amount_mismatch],
  ] as const)('gives the seller a USDT line for a %s review instead of the generic one', (reviewReason, copy) => {
    const { order } = createUsdtOrderFixture('final');
    renderCard(order, createPaymentFixture('manual_review', { adapter: 'paykit', reviewReason }), false);

    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(copy);
    expect(screen.getByTestId('payment-manual-review-copy')).not.toHaveTextContent(/verified event/);
  });

  it.each(['unpinned_legacy', 'unknown', null] as const)(
    'keeps the generic review line for the seller when the reason is %s',
    (reviewReason) => {
      const { order } = createUsdtOrderFixture('final');
      renderCard(order, createPaymentFixture('manual_review', { adapter: 'paykit', reviewReason }), false);

      expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(/A verified event arrived/);
    },
  );

  it('leaves the buyer review copy untouched by the seller line', () => {
    const { order } = createUsdtOrderFixture('final');
    renderCard(
      order,
      createPaymentFixture('manual_review', { adapter: 'paykit', reviewReason: 'late_settlement' }),
      true,
    );

    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(
      'Payment received — the seller is reviewing it.',
    );
  });

  it('puts an amount-mismatch review in USDT terms for the buyer', () => {
    const { order } = createUsdtOrderFixture('final');
    renderCard(
      order,
      createPaymentFixture('manual_review', { adapter: 'paykit', reviewReason: 'amount_mismatch' }),
      true,
    );

    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(
      'The USDT amount does not match. The seller is reviewing it.',
    );
  });

  it('shows accurate upstream_inconsistent review copy for USDT buyer and seller (#581)', () => {
    const { order } = createUsdtOrderFixture('final');
    const payment = createPaymentFixture('manual_review', {
      adapter: 'paykit',
      reviewReason: 'upstream_inconsistent',
    });

    const buyer = renderCard(order, payment, true);
    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(
      'The payment provider reported an inconsistent payment status. The seller will check their wallet to see whether your payment arrived.',
    );
    buyer.unmount();

    renderCard(order, payment, false);
    const sellerCopy = screen.getByTestId('payment-manual-review-copy');
    expect(sellerCopy).toHaveTextContent(/check your wallet/i);
    expect(sellerCopy).toHaveTextContent(/USDT/);
    expect(sellerCopy).toHaveTextContent(/No funds are held by this marketplace\./);
    expect(sellerCopy).not.toHaveTextContent(/A verified event arrived/);
  });

  it('names USDT, not Bitcoin, when the seller must return money for a USDT payment', () => {
    const { order } = createUsdtOrderFixture('final');
    const { container } = renderCard(
      order,
      createPaymentFixture('manual_review', { adapter: 'paykit', reviewReason: 'refund_required' }),
      false,
    );

    expect(container).toHaveTextContent(CHECKOUT_HOLD_COPY.refundRequiredUsdtSeller);
    expect(container).not.toHaveTextContent(/bitcoin/i);
  });

  it('never labels a Locks-verified receipt Bitcoin, whichever rail paid it', () => {
    const payment = createPaymentFixture('confirmed', { adapter: 'locks', locksBundleId: undefined });
    const order = createOrderFixture('paid', { paymentId: payment.id, paymentMethod: null });
    const { container } = renderCard(order, payment, true);

    expect(screen.getByText('Locks/Paykit')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/Bitcoin|₿/);
    expect(screen.queryByTestId('usdt-payment-summary')).not.toBeInTheDocument();
  });

  it('leaves a Bitcoin order without any USDT copy', () => {
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });
    const order = createOrderFixture('pending_payment', {
      paymentId: payment.id,
      paymentMethod: 'bitcoin',
      paykitRequestState: 'pending',
      paykitDeliveryState: 'delivered',
    });
    const { container } = renderCard(order, payment, true);

    expect(screen.getByText('₿ Bitcoin')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/USDT|Arbitrum/);
    expect(screen.queryByTestId('usdt-payment-summary')).not.toBeInTheDocument();
  });

  it('keeps showing a USDT order that is no longer offered, whatever the flag says', () => {
    renderPhase('received', true);

    expect(screen.getByTestId('usdt-payment-summary')).toBeInTheDocument();
  });
});

describe('MarketplacePaymentStatusCard — method picker', () => {
  function unboundOrder() {
    const payment = createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' });
    const order = createOrderFixture('pending_payment', {
      paymentId: payment.id,
      paymentMethod: null,
      holdExpiresAt: '2026-08-20T21:15:00.000Z',
    });
    return { order, payment };
  }

  it('offers one Continue with Paykit button, naming Bitcoin or USDT, and binds paykit', async () => {
    methodPayment.availableMethods = ['paykit', 'paypal'];
    methodPayment.paykitAssets = ['BTC', 'USDT'];
    const { order, payment } = unboundOrder();
    renderCard(order, payment, true);

    const button = screen.getByRole('button', { name: /Continue with Paykit/ });
    expect(
      within(button.parentElement as HTMLElement).getByRole('button', { name: /Continue with PayPal/ }),
    ).toBeVisible();
    expect(screen.getByTestId('order-payment-paykit-hint')).toHaveTextContent(
      'Paykit: pay in Bitkit with Bitcoin or USDT.',
    );
    await userEvent.setup().click(button);

    expect(methodPayment.bind).toHaveBeenCalledWith('paykit');
  });

  it('never offers separate Bitcoin or USDT buttons', () => {
    methodPayment.availableMethods = ['paykit', 'paypal'];
    methodPayment.paykitAssets = ['BTC'];
    const { order, payment } = unboundOrder();
    renderCard(order, payment, true);

    expect(screen.queryByRole('button', { name: /Continue with (Bitcoin|USDT)/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('order-payment-paykit-hint')).toHaveTextContent('pay in Bitkit with Bitcoin.');
  });
});
