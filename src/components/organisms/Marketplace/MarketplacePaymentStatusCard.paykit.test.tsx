import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMarketplaceOrderPayment } from '@/hooks/useMarketplaceOrderPayment/useMarketplaceOrderPayment';
import { PAYMENT_RECEIVED_REVIEW_COPY, PAYMENT_SEEN_HOLD_COPY } from '@/libs/commerce/bitcoin-buyer-status';
import { APPROVE_IN_BITKIT_FALLBACK_COPY } from '@/libs/commerce/checkout-hold';
import { PAYMENT_RAIL_BADGE } from '@/libs/commerce/paykit-rail';
import {
  PAYKIT_USDT_FINALITY_EXPECTATION_COPY,
  USDT_BUYER_PHASE_COPY,
  USDT_SELLER_PHASE_COPY,
  USDT_WALLET_HINT,
} from '@/libs/commerce/usdt-buyer-status';
import { installTranslatorDomGuard, uninstallTranslatorDomGuard } from '@/libs/dom/translator-dom-guard';
import {
  PAYKIT_AWAITING_STALL_AFTER_MS,
  PAYKIT_STALL_PROMPT_COPY,
} from '@/molecules/Marketplace/PaykitSellerContactStep';
import { createPaymentFixture } from '@/test/fixtures/commerce/orders';
import { createPaykitOrderFixture, type PaykitOrderPhase } from '@/test/fixtures/commerce/paykit-orders';
import { setupFixedDateLocale } from '@/test-utils/date-locale';
import { translateTextNodes } from '@/test-utils/page-translator';
import { MarketplacePaymentStatusCard } from './MarketplacePaymentStatusCard';

setupFixedDateLocale('en-US');

const auth = vi.hoisted(() => ({ currentUserPubky: 'b'.repeat(52) }));
const clipboardMocks = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/libs/utils/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/libs/utils/utils')>();
  return { ...actual, copyToClipboard: (args: { text: string }) => clipboardMocks.copyToClipboard(args) };
});

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: (args: unknown) => clipboardMocks.toast(args),
}));

vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value, size }: { value: string; size: number }) => (
    <div data-testid="qr-code" data-value={value} data-size={size} />
  ),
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
  { order, payment }: ReturnType<typeof createPaykitOrderFixture>,
  isBuyer: boolean,
  adapter: 'transaction-service' = 'transaction-service',
) {
  auth.currentUserPubky = isBuyer ? order.buyerPubky : order.sellerPubky;
  return render(
    <MarketplacePaymentStatusCard
      order={order}
      payment={payment}
      isBuyer={isBuyer}
      adapterMode={adapter}
      advancePayment={async () => false}
      onPaymentChanged={() => {}}
    />,
  );
}

function renderPhase(phase: PaykitOrderPhase, isBuyer: boolean, overrides = {}) {
  return renderCard(createPaykitOrderFixture(phase, overrides), isBuyer);
}

beforeEach(() => {
  // A minute after the fixtures' orders were created: their holds and approval times are still ahead.
  vi.setSystemTime(new Date('2026-08-20T20:47:00.000Z'));
  runtime.paykitServerApi = 'fork';
  clipboardMocks.copyToClipboard.mockReset();
  clipboardMocks.toast.mockReset();
  vi.mocked(useMarketplaceOrderPayment).mockImplementation(() => ({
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
  }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('MarketplacePaymentStatusCard — one Paykit order before payment', () => {
  it('tells the buyer to pay in Bitkit with Bitcoin or USDT, without naming a rail yet', () => {
    const { container } = renderPhase('unpaid', true, { createdAt: '2026-08-20T20:46:00.000Z' });

    expect(screen.getByText(PAYMENT_RAIL_BADGE.paykit)).toBeInTheDocument();
    expect(screen.queryByText(PAYMENT_RAIL_BADGE.bitcoin)).not.toBeInTheDocument();
    expect(screen.queryByText(PAYMENT_RAIL_BADGE.usdt)).not.toBeInTheDocument();
    expect(screen.getByTestId('paykit-awaiting-status')).toHaveTextContent('Pay in Bitkit (Bitcoin or USDT)');
    expect(screen.getByTestId('paykit-awaiting-status')).toHaveTextContent('choose Bitcoin or USDT');
    expect(screen.getByTestId('paykit-accept-by')).toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:00 PM.');
    expect(container).not.toHaveTextContent(/Pay exactly/);
    expect(screen.queryByTestId('usdt-payment-awaiting')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bitcoin-payment-seen')).not.toBeInTheDocument();
  });

  it('names the approval deadline of the upstream Paykit server until two minutes are left', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-08-20T21:11:58.000Z'));
      runtime.paykitServerApi = 'upstream';
      renderPhase('unpaid', true, {
        createdAt: '2026-08-20T20:46:00.000Z',
        paykitExpiresAt: '2026-08-20T21:14:00.000Z',
      });

      expect(screen.getByTestId('paykit-accept-by')).toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:13 PM.');

      act(() => vi.advanceTimersByTime(3_000));
      expect(screen.getByTestId('paykit-accept-by')).toHaveTextContent(APPROVE_IN_BITKIT_FALLBACK_COPY);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['delivered', 'waiting_for_buyer', null])(
    'asks for the approval until the payment deadline, and for none after it (delivery: %s)',
    (paykitDeliveryState) => {
      vi.useFakeTimers();
      try {
        // A window of one minute that began a minute after the order was created.
        vi.setSystemTime(new Date('2026-08-20T21:13:00.000Z'));
        runtime.paykitServerApi = 'upstream';
        const { container } = renderPhase('unpaid', true, {
          createdAt: '2026-08-20T21:12:00.000Z',
          paykitExpiresAt: '2026-08-20T21:14:00.000Z',
          paykitDeliveryState,
        });
        const status = screen.getByTestId('paykit-awaiting-status');
        expect(status).toHaveTextContent('Pay in Bitkit (Bitcoin or USDT)');

        act(() => vi.advanceTimersByTime(58_000));
        expect(status).toHaveTextContent('Pay in Bitkit (Bitcoin or USDT)');
        expect(container).toHaveTextContent('Pay by Aug 20, 2026, 9:15 PM. If the window ends, the item restocks.');
        expect(screen.getByTestId('paykit-usdt-wallet-hint')).toBeInTheDocument();

        act(() => vi.advanceTimersByTime(3_000));

        expect(status).toHaveTextContent(
          /^Awaiting paymentIf a payment is still pending in Bitkit, another wallet or another device, let it finish or resolve it before you order again\.$/,
        );
        expect(screen.queryByTestId('paykit-accept-by')).not.toBeInTheDocument();
        expect(screen.queryByTestId('paykit-usdt-wallet-hint')).not.toBeInTheDocument();
        expect(container).toHaveTextContent('If the window ends, the item restocks.');
        expect(container).not.toHaveTextContent(/approve|pay by/i);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('stops asking for the approval at the end the order names', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-08-20T21:12:58.000Z'));
      runtime.paykitServerApi = 'upstream';
      const { container } = renderPhase('unpaid', true, {
        createdAt: '2026-08-20T20:44:00.000Z',
        paykitExpiresAt: '2026-08-20T21:14:00.000Z',
        paykitApprovalExpiresAt: '2026-08-20T21:13:00.000Z',
      });
      expect(screen.getByTestId('paykit-accept-by')).toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:13 PM.');

      act(() => vi.advanceTimersByTime(3_000));

      expect(screen.getByTestId('paykit-awaiting-status')).toHaveTextContent(/^Awaiting paymentIf a payment/);
      expect(container).not.toHaveTextContent(/approve|pay by/i);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('at the payment deadline on an open page', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-08-20T21:13:58.000Z'));
    });

    afterEach(() => {
      uninstallTranslatorDomGuard();
      vi.useRealTimers();
    });

    const renderUntilDeadline = (paykitDeliveryState: string) =>
      renderPhase('unpaid', true, {
        createdAt: '2026-08-20T20:44:00.000Z',
        paykitExpiresAt: '2026-08-20T21:14:00.000Z',
        paykitDeliveryState,
      });

    it('drops the time to pay by and the wallet hint when the delivery failed', () => {
      const { container } = renderUntilDeadline('failed');
      expect(container).toHaveTextContent('Pay by Aug 20, 2026, 9:15 PM. If the window ends, the item restocks.');
      expect(screen.getByTestId('paykit-usdt-wallet-hint')).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(3_000));

      expect(screen.getByTestId('paykit-delivery-failed')).toBeInTheDocument();
      expect(screen.getByTestId('paykit-awaiting-stalled')).toBeEmptyDOMElement();
      expect(screen.queryByTestId('paykit-usdt-wallet-hint')).not.toBeInTheDocument();
      expect(container).toHaveTextContent('If the window ends, the item restocks.');
      expect(container).not.toHaveTextContent(/pay by/i);
    });

    it('replaces the translated instructions', () => {
      installTranslatorDomGuard();
      const { container } = renderUntilDeadline('delivered');
      translateTextNodes(screen.getByTestId('paykit-payment-awaiting'));
      expect(container).toHaveTextContent('PT(Pay in Bitkit (Bitcoin or USDT))');

      act(() => vi.advanceTimersByTime(3_000));

      expect(screen.getByTestId('paykit-awaiting-status')).toHaveTextContent(/^Awaiting paymentIf a payment/);
      expect(container).toHaveTextContent('If the window ends, the item restocks.');
      expect(container).not.toHaveTextContent(/approve|pay by|pay in bitkit/i);
    });
  });

  it.each(['delivered', 'pending', null])(
    'leads with the approval deadline, then names the hold as what it is (delivery: %s)',
    (paykitDeliveryState) => {
      const { container } = renderPhase('unpaid', true, {
        createdAt: '2026-08-20T20:46:00.000Z',
        holdExpiresAt: '2026-08-20T21:45:00.000Z',
        paykitDeliveryState,
      });

      const approveBy = screen.getByTestId('paykit-accept-by');
      expect(approveBy).toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:15 PM.');
      expect(approveBy).not.toHaveTextContent(/minutes/);
      expect(screen.getByTestId('paykit-payment-awaiting').firstElementChild).toBe(approveBy);
      expect(approveBy.nextElementSibling).toHaveTextContent(
        /^The item is held for you until Aug 20, 2026, 9:45 PM\. If the window ends, the item restocks\.$/,
      );
      expect(container).not.toHaveTextContent(/pay by/i);
    },
  );

  it.each([
    ['the request is not in Bitkit yet', { paykitDeliveryState: 'waiting_for_buyer' }],
    ['the delivery failed', { paykitDeliveryState: 'failed' }],
    ['the approval ends with the hold', { paykitApprovalExpiresAt: '2026-08-20T21:15:00.000Z' }],
  ])('keeps the time to pay by when %s', (_when, overrides) => {
    const { container } = renderPhase('unpaid', true, { createdAt: '2026-08-20T20:46:00.000Z', ...overrides });

    expect(container).toHaveTextContent('Pay by Aug 20, 2026, 9:15 PM. If the window ends, the item restocks.');
    expect(container).not.toHaveTextContent(/held for you/);
  });

  it("names an auction winner's payment deadline as the time to pay by, not as the end of the hold", () => {
    renderPhase('unpaid', true, {
      auctionAggregateId: 'auction-1',
      createdAt: '2026-08-20T20:46:00.000Z',
      paykitApprovalExpiresAt: '2026-08-20T21:06:00.000Z',
      paykitExpiresAt: '2026-08-20T21:07:00.000Z',
      holdExpiresAt: '2026-08-20T21:15:00.000Z',
    });

    const approveBy = screen.getByTestId('paykit-accept-by');
    expect(approveBy).toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:06 PM.');
    expect(approveBy.nextElementSibling).toHaveTextContent(
      /^Pay by Aug 20, 2026, 9:07 PM\. If the window ends, the item restocks\.$/,
    );
  });

  it('stops naming an estimated approval time once it has passed', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-20T20:59:58.000Z'));
    renderPhase('unpaid', true, { createdAt: '2026-08-20T20:46:00.000Z' });
    const approveBy = screen.getByTestId('paykit-accept-by');
    expect(approveBy).toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:00 PM.');

    act(() => vi.advanceTimersByTime(3_000));

    expect(approveBy).toHaveTextContent(APPROVE_IN_BITKIT_FALLBACK_COPY);
    expect(approveBy.nextElementSibling).toHaveTextContent(
      /^Pay by Aug 20, 2026, 9:15 PM\. If the window ends, the item restocks\.$/,
    );
  });

  it.each([
    ['delivered', null],
    ['delivered', '2026-08-20T21:16:00.000Z'],
    ['pending', null],
    [null, null],
    ['waiting_for_buyer', null],
  ])(
    'asks for no payment once the hold is over on an open page (delivery: %s, approval end: %s)',
    (paykitDeliveryState, paykitApprovalExpiresAt) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-08-20T21:14:58.000Z'));
      const { container } = renderPhase('unpaid', true, {
        createdAt: '2026-08-20T20:46:00.000Z',
        paykitDeliveryState,
        paykitApprovalExpiresAt,
      });
      const status = screen.getByTestId('paykit-awaiting-status');
      expect(status).toHaveTextContent('Pay in Bitkit (Bitcoin or USDT)');
      expect(status).toHaveTextContent(
        paykitDeliveryState === 'waiting_for_buyer' ? 'Keep Bitkit open' : 'approve the payment request',
      );
      expect(screen.getByTestId('paykit-usdt-wallet-hint')).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(3_000));

      expect(status).toHaveTextContent(
        /^Awaiting paymentIf a payment is still pending in Bitkit, another wallet or another device, let it finish or resolve it before you order again\.$/,
      );
      expect(screen.queryByTestId('paykit-accept-by')).not.toBeInTheDocument();
      expect(screen.queryByTestId('paykit-usdt-wallet-hint')).not.toBeInTheDocument();
      expect(container).not.toHaveTextContent(/approve|pay in bitkit|keep bitkit open|held for you/i);
      expect(container).toHaveTextContent('Pay by Aug 20, 2026, 9:15 PM. If the window ends, the item restocks.');
    },
  );

  it('names no window once the order carries no deadline', () => {
    renderPhase('unpaid', true, { holdExpiresAt: null });

    expect(screen.getByTestId('paykit-accept-by')).toHaveTextContent(APPROVE_IN_BITKIT_FALLBACK_COPY);
  });

  it('adds the USDT wallet hint and finality expectation only when USDT is offered', () => {
    renderPhase('unpaid', true);
    expect(screen.getByTestId('paykit-usdt-wallet-hint')).toHaveTextContent(USDT_WALLET_HINT);
    expect(screen.getByTestId('paykit-usdt-finality-note')).toHaveTextContent(PAYKIT_USDT_FINALITY_EXPECTATION_COPY);
  });

  it('names Bitcoin alone, with no USDT hint, when the order offered only Bitcoin', () => {
    const { container } = renderPhase('unpaid', true, { acceptedAssets: ['BTC'] });

    expect(screen.getByTestId('paykit-awaiting-status')).toHaveTextContent('Pay in Bitkit (Bitcoin)');
    expect(container).not.toHaveTextContent(/USDT/);
  });

  it('treats an order that carries no asset list as Bitcoin only', () => {
    const { container } = renderPhase('unpaid', true, { acceptedAssets: undefined });

    expect(screen.getByTestId('paykit-awaiting-status')).toHaveTextContent('Pay in Bitkit (Bitcoin)');
    expect(container).not.toHaveTextContent(/USDT/);
  });

  it('asks for approval only once the request can be in Bitkit', () => {
    const { unmount } = renderPhase('unpaid', true, { paykitDeliveryState: 'waiting_for_buyer' });

    const status = screen.getByTestId('paykit-awaiting-status');
    expect(status).toHaveTextContent('Waiting for Bitkit. Keep Bitkit open to receive the payment request.');
    expect(status).not.toHaveTextContent(/approve/i);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    unmount();
    renderPhase('unpaid', true, { paykitDeliveryState: 'delivered' });
    expect(screen.getByTestId('paykit-awaiting-status')).toHaveTextContent('approve the payment request');
    expect(screen.getByTestId('paykit-accept-by')).toHaveTextContent('Approve in Bitkit');
    expect(screen.getByTestId('paykit-awaiting-status')).not.toHaveTextContent('Waiting for Bitkit');
  });

  it('does not claim non-delivery when the request could not be confirmed', () => {
    const { order, payment } = createPaykitOrderFixture('unpaid', { paykitDeliveryState: 'failed' });
    const { container } = renderCard({ order, payment }, true);
    const expectedPubky = `pubky${order.sellerPubky}`;

    expect(screen.getByTestId('paykit-delivery-failed')).toHaveTextContent(
      "We couldn't confirm the payment request reached Bitkit. Check Bitkit, or cancel this checkout to try again.",
    );
    expect(screen.getByTestId('paykit-seller-contact')).toBeInTheDocument();
    expect(screen.getByTestId('qr-code')).toHaveAttribute('data-value', expectedPubky);
    expect(screen.getByTestId('paykit-bitkit-link')).toHaveAttribute('href', `bitkit://contact?pubky=${expectedPubky}`);
    expect(container).not.toHaveTextContent(/didn.t receive/);
    expect(container).not.toHaveTextContent(/Payment request sent/);
    expect(screen.queryByTestId('paykit-awaiting-status')).not.toBeInTheDocument();
  });

  it.each(['pending', 'waiting_for_buyer', 'delivered'] as const)(
    'shows the seller add-contact QR and Open in Bitkit link up front when delivery is %s',
    async (paykitDeliveryState) => {
      clipboardMocks.copyToClipboard.mockResolvedValue(undefined);
      const { order, payment } = createPaykitOrderFixture('unpaid', { paykitDeliveryState });
      const expectedPubky = `pubky${order.sellerPubky}`;
      renderCard({ order, payment }, true);

      expect(screen.getByTestId('paykit-seller-contact')).toBeInTheDocument();

      const qrButton = screen.getByTestId('paykit-handshake-qr');
      expect(qrButton).toHaveAttribute('data-cy', 'paykit-handshake-qr');
      expect(qrButton).not.toHaveClass('hidden');
      expect(screen.getByTestId('qr-code')).toHaveAttribute('data-value', expectedPubky);
      expect(screen.getByTestId('qr-code')).toHaveAttribute('data-size', '112');

      const bitkitLink = screen.getByTestId('paykit-bitkit-link');
      expect(bitkitLink).toHaveAttribute('data-cy', 'paykit-bitkit-link');
      expect(bitkitLink).not.toHaveClass('lg:hidden');
      expect(bitkitLink).toHaveAttribute('href', `bitkit://contact?pubky=${expectedPubky}`);

      fireEvent.click(qrButton);
      await vi.waitFor(() =>
        expect(clipboardMocks.toast).toHaveBeenCalledWith({
          title: 'Pubky copied to clipboard',
          description: expectedPubky,
        }),
      );
      expect(clipboardMocks.copyToClipboard).toHaveBeenCalledWith({ text: expectedPubky });
    },
  );

  describe('stall prompt while awaiting payment', () => {
    const CREATED_AT = '2026-08-20T20:46:00.000Z';

    afterEach(() => {
      vi.useRealTimers();
    });

    it('shows the retry guidance 60s after order creation and hides it once a payment is seen', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(CREATED_AT));
      const { order, payment } = createPaykitOrderFixture('unpaid', {
        createdAt: CREATED_AT,
        paykitDeliveryState: 'delivered',
      });
      auth.currentUserPubky = order.buyerPubky;
      const { rerender } = render(
        <MarketplacePaymentStatusCard
          order={order}
          payment={payment}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
          checkoutActions={<button type="button">Cancel checkout</button>}
        />,
      );

      expect(screen.getByTestId('paykit-awaiting-stalled')).toBeEmptyDOMElement();

      act(() => {
        vi.advanceTimersByTime(PAYKIT_AWAITING_STALL_AFTER_MS - 1_000);
      });
      expect(screen.getByTestId('paykit-awaiting-stalled')).toBeEmptyDOMElement();

      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(screen.getByTestId('paykit-awaiting-stalled')).toHaveTextContent(PAYKIT_STALL_PROMPT_COPY);
      expect(screen.getByRole('button', { name: 'Cancel checkout' })).toBeInTheDocument();

      rerender(
        <MarketplacePaymentStatusCard
          order={{ ...order, paykitRequestState: 'detected' }}
          payment={payment}
          isBuyer
          adapterMode="transaction-service"
          advancePayment={async () => false}
          onPaymentChanged={() => {}}
          checkoutActions={<button type="button">Cancel checkout</button>}
        />,
      );
      expect(screen.queryByTestId('paykit-seller-contact')).not.toBeInTheDocument();
      expect(screen.queryByTestId('paykit-handshake-qr')).not.toBeInTheDocument();
      expect(screen.queryByTestId('paykit-bitkit-link')).not.toBeInTheDocument();
      expect(screen.queryByTestId('paykit-awaiting-stalled')).not.toBeInTheDocument();
    });

    it('derives the stall prompt from order creation time across reloads and remounts', () => {
      vi.useFakeTimers();
      const createdMs = Date.parse(CREATED_AT);
      // Mounting 55s after creation should reveal the prompt after 5s, not a fresh 60s.
      vi.setSystemTime(new Date(createdMs + 55_000));
      const { unmount } = renderPhase('unpaid', true, {
        createdAt: CREATED_AT,
        paykitDeliveryState: 'delivered',
      });
      expect(screen.getByTestId('paykit-awaiting-stalled')).toBeEmptyDOMElement();

      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByTestId('paykit-awaiting-stalled')).toHaveTextContent(PAYKIT_STALL_PROMPT_COPY);
      unmount();

      // Returning 10 minutes after creation shows the prompt immediately on mount.
      vi.setSystemTime(new Date(createdMs + 10 * 60 * 1_000));
      renderPhase('unpaid', true, {
        createdAt: CREATED_AT,
        paykitDeliveryState: 'delivered',
      });
      expect(screen.getByTestId('paykit-awaiting-stalled')).toHaveTextContent(PAYKIT_STALL_PROMPT_COPY);
    });

    it('does not show the stall prompt when delivery already failed', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(CREATED_AT));
      renderPhase('unpaid', true, { createdAt: CREATED_AT, paykitDeliveryState: 'failed' });

      act(() => {
        vi.advanceTimersByTime(PAYKIT_AWAITING_STALL_AFTER_MS * 2);
      });
      expect(screen.getByTestId('paykit-awaiting-stalled')).toBeEmptyDOMElement();
      expect(screen.getByTestId('paykit-delivery-failed')).toBeInTheDocument();
    });
  });

  it('puts the checkout action next to the unconfirmed-delivery copy, else under the awaiting status', () => {
    const failed = createPaykitOrderFixture('unpaid', { paykitDeliveryState: 'failed' });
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

    const delivered = createPaykitOrderFixture('unpaid');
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
    expect(screen.getByTestId('paykit-awaiting-status')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel checkout' })).toBeInTheDocument();
  });

  it.each([
    ['pending', 'pending', true, true],
    ['pending', null, true, true],
    ['pending', 'failed', false, false],
    ['awaiting_seller_confirmation', 'failed', true, false],
  ] as const)(
    'for a request %s whose delivery reads %s (buyer: %s), renders the passed checkout action: %s',
    (paykitRequestState, paykitDeliveryState, isBuyer, shown) => {
      const { order, payment } = createPaykitOrderFixture('unpaid', { paykitRequestState, paykitDeliveryState });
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

  it('tells the buyer of an elapsed checkout not to pay a request it could not confirm', () => {
    const payment = createPaymentFixture('expired', { adapter: 'paykit' });
    const { order } = createPaykitOrderFixture('unpaid', {
      state: 'cancelled',
      paymentId: payment.id,
      cancellationReason: 'payment window elapsed',
      paykitDeliveryState: 'failed',
    });
    renderCard({ order, payment }, true);

    expect(screen.getByTestId('paykit-delivery-failed')).toHaveTextContent(
      "We couldn't confirm the payment request reached Bitkit in time. If you see it in Bitkit, don't pay it. Start a new checkout.",
    );
  });

  it('shows the seller the neutral badge and no buyer instructions', () => {
    renderPhase('unpaid', false);

    expect(screen.getByText(PAYMENT_RAIL_BADGE.paykit)).toBeInTheDocument();
    expect(screen.queryByTestId('paykit-payment-awaiting')).not.toBeInTheDocument();
    expect(screen.queryByTestId('paykit-seller-contact')).not.toBeInTheDocument();
  });

  it('switches to the Bitcoin tables once the service sees a Bitcoin payment', () => {
    renderPhase('unpaid', true, { paykitRequestState: 'awaiting_seller_confirmation' });

    expect(screen.getByTestId('bitcoin-payment-seen')).toBeInTheDocument();
    expect(screen.queryByTestId('paykit-payment-awaiting')).not.toBeInTheDocument();
    expect(screen.queryByTestId('paykit-seller-contact')).not.toBeInTheDocument();
  });
});

describe('MarketplacePaymentStatusCard — one Paykit order after payment', () => {
  it('follows Bitcoin when the observed asset is BTC', () => {
    const { container } = renderPhase('paid-bitcoin', true);

    expect(screen.getByText(PAYMENT_RAIL_BADGE.bitcoin)).toBeInTheDocument();
    expect(screen.queryByText(PAYMENT_RAIL_BADGE.paykit)).not.toBeInTheDocument();
    expect(screen.queryByTestId('usdt-paid-as')).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent(/USDT/);
  });

  it.each([
    [true, USDT_BUYER_PHASE_COPY.received],
    [false, USDT_SELLER_PHASE_COPY.received],
  ])('follows USDT when the observed asset is USDT (buyer: %s)', (isBuyer, copy) => {
    renderPhase('paid-usdt', isBuyer);

    expect(screen.getByText(PAYMENT_RAIL_BADGE.usdt)).toBeInTheDocument();
    expect(screen.queryByText(PAYMENT_RAIL_BADGE.paykit)).not.toBeInTheDocument();
    expect(screen.getByTestId('usdt-paid-as')).toHaveTextContent('$137.00, paid as 137.000000 USDT');
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(copy);
  });

  it('tells the buyer a USDT payment held for review was received', () => {
    const { order } = createPaykitOrderFixture('paid-usdt');
    renderCard({ order, payment: createPaymentFixture('manual_review', { adapter: 'paykit' }) }, true);

    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(PAYMENT_RECEIVED_REVIEW_COPY);
  });

  it('asks the seller to confirm a USDT payment that waits for them, in USDT', () => {
    const { order } = createPaykitOrderFixture('paid-usdt');
    renderCard(
      {
        order: {
          ...order,
          state: 'pending_payment',
          paykitRequestState: 'awaiting_seller_confirmation',
          paymentConfirmation: 'seller',
          paykitObservation: {
            txid: `0x${'9f2c'.repeat(16)}`,
            asset: 'USDT',
            observedUnits: 137_000_000,
            confirmations: 1,
            amountMatched: true,
            disappeared: false,
          },
        },
        payment: createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' }),
      },
      false,
    );

    expect(screen.getByTestId('seller-bitcoin-confirm-prompt')).toHaveTextContent(
      'Confirm you received 137.000000 USDT',
    );
    expect(screen.getByText('137.000000 USDT', { selector: 'dd' })).toBeInTheDocument();
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(USDT_SELLER_PHASE_COPY.seen);
  });

  it('tells the buyer a USDT payment waits for the seller', () => {
    const { order } = createPaykitOrderFixture('paid-usdt');
    renderCard(
      {
        order: {
          ...order,
          state: 'pending_payment',
          paykitRequestState: 'awaiting_seller_confirmation',
          paykitSellerConfirmationDeadline: '2099-01-02T10:00:00.000Z',
        },
        payment: createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' }),
      },
      true,
    );

    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(USDT_BUYER_PHASE_COPY.seen);
    expect(screen.getByTestId('usdt-seller-confirms-by')).toHaveTextContent(/^Seller confirms by .+ left$/);
    expect(screen.getByTestId('usdt-seen-hold-copy')).toHaveTextContent(PAYMENT_SEEN_HOLD_COPY);
    expect(screen.queryByTestId('seller-bitcoin-confirm-prompt')).not.toBeInTheDocument();
    expect(screen.queryByTestId('usdt-payment-awaiting')).not.toBeInTheDocument();
    expect(screen.queryByText(USDT_BUYER_PHASE_COPY.awaiting)).not.toBeInTheDocument();
  });

  it('shows a USDT observation with no amount as not provided, never as zero', () => {
    const { order } = createPaykitOrderFixture('paid-usdt');
    renderCard(
      {
        order: {
          ...order,
          state: 'pending_payment',
          paykitRequestState: 'awaiting_seller_confirmation',
          paymentConfirmation: 'seller',
          paykitObservation: {
            txid: `0x${'9f2c'.repeat(16)}`,
            asset: 'USDT',
            observedUnits: null,
            confirmations: 1,
            amountMatched: true,
            disappeared: false,
          },
        },
        payment: createPaymentFixture('awaiting_entitlement', { adapter: 'paykit' }),
      },
      false,
    );

    expect(screen.queryByText('0.000000 USDT')).not.toBeInTheDocument();
    expect(screen.getByText('Observed amount').nextElementSibling).toHaveTextContent('Not provided');
  });
});

describe('MarketplacePaymentStatusCard — a payment on both rails', () => {
  const BITCOIN_TXID = 'ab'.repeat(32);
  const USDT_TX_HASH = `0x${'cd'.repeat(32)}`;
  // As the service sends them: satoshis without an asset for Bitcoin, millionths for USDT.
  const bitcoinSeen = { txid: BITCOIN_TXID, observedSats: 6173, confirmations: 3, amountMatched: false };
  const usdtSeen = {
    txid: USDT_TX_HASH,
    observedSats: null,
    asset: 'USDT',
    observedUnits: 5_250_000,
    confirmations: 1,
  };
  const alsoUsdt = { otherRailAsset: 'USDT', otherRailAmount: 5_250_000, otherRailReference: USDT_TX_HASH };
  const alsoBitcoin = { otherRailAsset: 'BTC', otherRailAmount: 6173, otherRailReference: BITCOIN_TXID };

  const heldForReview = (observation: Record<string, unknown> | null, paidIn: 'unpaid' | 'paid-usdt' = 'unpaid') => {
    const { order } = createPaykitOrderFixture(paidIn, {
      state: 'pending_payment',
      paykitObservation: observation as never,
    });
    return {
      order,
      payment: createPaymentFixture('manual_review', {
        adapter: 'paykit',
        reviewReason: 'amount_mismatch',
        manualReviewEnteredAt: '2026-08-20T21:00:00.000Z',
      }),
    };
  };
  const fact = (label: string) => screen.getByText(label).nextElementSibling;

  it('lets the seller resolve it with the neutral title and names both payments', () => {
    renderCard(heldForReview({ ...bitcoinSeen, ...alsoUsdt, paidRailUnknown: true }), false);

    expect(screen.getByTestId('seller-bitcoin-resolve-prompt')).toHaveTextContent('Resolve payment review');
    expect(fact('Transaction ID')).toHaveTextContent(BITCOIN_TXID);
    expect(fact('Observed amount')).toHaveTextContent('₿6,173');
    expect(fact('Also paid in')).toHaveTextContent('USDT');
    expect(fact('Amount paid there')).toHaveTextContent('5.250000 USDT');
    expect(fact('Reference there')).toHaveTextContent(USDT_TX_HASH);
  });

  it('names both payments when the USDT one came first', () => {
    renderCard(heldForReview({ ...usdtSeen, ...alsoBitcoin }, 'paid-usdt'), false);

    expect(screen.getByTestId('seller-usdt-resolve-prompt')).toBeInTheDocument();
    expect(fact('Transaction ID')).toHaveTextContent(USDT_TX_HASH);
    expect(fact('Observed amount')).toHaveTextContent('5.250000 USDT');
    expect(fact('Also paid in')).toHaveTextContent('BTC');
    expect(fact('Amount paid there')).toHaveTextContent('₿6,173');
    expect(fact('Reference there')).toHaveTextContent(BITCOIN_TXID);
  });

  it('claims no wrong USDT amount for a payment on both rails, only for one on USDT alone', () => {
    const wrongAmount = "This USDT payment doesn't match the order total";
    const { unmount } = renderCard(heldForReview({ ...usdtSeen, ...alsoBitcoin }, 'paid-usdt'), false);
    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent('must resolve this order manually');
    expect(screen.getByTestId('payment-manual-review-copy')).not.toHaveTextContent(wrongAmount);
    unmount();

    renderCard(heldForReview(usdtSeen, 'paid-usdt'), false);
    expect(screen.getByTestId('payment-manual-review-copy')).toHaveTextContent(wrongAmount);
  });

  it.each([
    ['', 'Not provided'],
    [' ', 'Not provided'],
    ['5.25', 'Not provided'],
    ['5250000', '5.250000 USDT'],
  ])('reads the amount %j on the other rail as %s', (otherRailAmount, shown) => {
    renderCard(heldForReview({ ...bitcoinSeen, ...alsoUsdt, otherRailAmount }), false);

    expect(fact('Amount paid there')).toHaveTextContent(shown);
  });

  it.each([
    ['Bitcoin', bitcoinSeen, 'unpaid', 'seller-bitcoin-resolve-prompt'],
    ['USDT', usdtSeen, 'paid-usdt', 'seller-usdt-resolve-prompt'],
  ] as const)('adds no payment facts when only %s was paid', (_rail, observation, paidIn, prompt) => {
    renderCard(heldForReview(observation, paidIn), false);

    expect(screen.getByTestId(prompt)).toBeInTheDocument();
    expect(screen.queryByText('Transaction ID')).not.toBeInTheDocument();
    expect(screen.queryByText('Also paid in')).not.toBeInTheDocument();
  });

  it('shows the buyer the generic review line, in no rail terms', () => {
    renderCard(heldForReview({ ...bitcoinSeen, ...alsoUsdt }), true);

    expect(screen.getByTestId('payment-manual-review-copy')).toBeInTheDocument();
    expect(screen.queryByTestId('seller-bitcoin-resolve-prompt')).not.toBeInTheDocument();
  });
});

describe('MarketplacePaymentStatusCard — legacy orders', () => {
  it.each([
    ['bitcoin', PAYMENT_RAIL_BADGE.bitcoin],
    ['usdt', PAYMENT_RAIL_BADGE.usdt],
  ] as const)('keeps rendering a %s order from its method alone', (method, badge) => {
    const { order, payment } = createPaykitOrderFixture('unpaid', {
      paymentMethod: method,
      paymentAsset: undefined,
      acceptedAssets: undefined,
    });
    renderCard({ order, payment }, true);

    expect(screen.getByText(badge)).toBeInTheDocument();
    expect(screen.queryByText(PAYMENT_RAIL_BADGE.paykit)).not.toBeInTheDocument();
    expect(screen.queryByTestId('paykit-payment-awaiting')).not.toBeInTheDocument();
  });
});
