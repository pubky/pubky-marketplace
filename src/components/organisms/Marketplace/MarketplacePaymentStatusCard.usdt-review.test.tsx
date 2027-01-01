import { render, type RenderOptions, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as intl from 'next-intl';
import type { PropsWithChildren } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommerceAdapterMode } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { ClientErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { createOrderFixture, createPaymentFixture } from '@/test/fixtures/commerce/orders';
import { createUsdtOrderFixture } from '@/test/fixtures/commerce/usdt-orders';
import { USDT_RESOLVE_TX_HASH } from '@/test/fixtures/commerce/usdt-payment-review.wire';
import { REFUND_FIXTURE_ADDRESS } from '@/test/fixtures/commerce/usdt-refund.wire';
import { setupFixedDateLocale } from '@/test-utils/date-locale';
import { MarketplacePaymentStatusCard } from './MarketplacePaymentStatusCard';
import { MarketplaceUsdtRefundAddress } from './MarketplaceUsdtRefundAddress';

const auth = vi.hoisted(() => ({ currentUserPubky: 's'.repeat(52) }));

vi.mock('@/libs/runtime-config/runtime-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/libs/runtime-config/runtime-config')>();
  return { ...actual, getDeployEnv: () => 'production' };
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
  useMarketplaceOrderPayment: () => ({
    availableMethods: null,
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

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getOrFetchListingIfFound: vi.fn(async () => ({ digitalLock: null })),
    executeMarketplaceCommand: vi.fn(async () => ({ ok: true })),
    confirmBitcoinPayment: vi.fn(),
    resolveBitcoinPayment: vi.fn(),
  },
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string }) => unknown) =>
    selector({ currentUserPubky: auth.currentUserPubky }),
}));

const HASH_COPY = 'Enter the Arbitrum transaction hash (0x followed by 64 characters).';
const NO_ADDRESS_COPY = "Ask the buyer to confirm a refund address first. It's on their order page.";

const CONFIRMED_DESTINATION = {
  address: REFUND_FIXTURE_ADDRESS,
  network: 'arbitrum-one',
  asset: 'USDT',
  source: 'buyer_entered',
  confirmedAt: '2026-10-09T16:00:00.000Z',
} as const;

function reviewFixtures(
  options: {
    destination?: boolean;
    reviewReason?:
      | 'late_settlement'
      | 'refund_required'
      | 'amount_mismatch'
      | 'unpinned_legacy'
      | 'upstream_inconsistent'
      | 'unknown'
      | null;
    orderOverrides?: Partial<ReturnType<typeof createOrderFixture>>;
  } = {},
) {
  const { order } = createUsdtOrderFixture('final', {
    refundDestination: options.destination === false ? null : CONFIRMED_DESTINATION,
    ...options.orderOverrides,
  });
  const payment = createPaymentFixture('manual_review', {
    adapter: 'paykit',
    reviewReason: options.reviewReason ?? 'amount_mismatch',
    manualReviewEnteredAt: '2026-10-09T15:00:00.000Z',
  });
  return { order, payment };
}

function abandonedFixtures(
  basis: 'seller_unresponsive' | 'seller_attestation' | null,
  orderOverrides: Partial<ReturnType<typeof createOrderFixture>> = {},
) {
  const { order } = createUsdtOrderFixture('final', {
    state: 'cancelled',
    receiptId: null,
    paymentFinality: null,
    cancellationReason: 'closed after manual review',
    ...orderOverrides,
  });
  const payment = createPaymentFixture('expired', {
    adapter: 'paykit',
    reviewReason: 'amount_mismatch',
    resolutionOutcome: 'abandoned',
    resolutionBasis: basis,
  });
  return { order, payment };
}

function renderCard(
  { order, payment }: ReturnType<typeof reviewFixtures>,
  { isBuyer = false, onPaymentChanged = vi.fn(), adapterMode = 'transaction-service' as CommerceAdapterMode } = {},
  wrapper?: RenderOptions['wrapper'],
) {
  auth.currentUserPubky = isBuyer ? order.buyerPubky : order.sellerPubky;
  return render(
    <MarketplacePaymentStatusCard
      order={order}
      payment={payment}
      isBuyer={isBuyer}
      adapterMode={adapterMode}
      advancePayment={async () => false}
      onPaymentChanged={onPaymentChanged}
    />,
    { wrapper },
  );
}

async function chooseOutcome(outcome: 'paid' | 'refunded' | 'abandoned') {
  await userEvent.setup().selectOptions(screen.getByLabelText('Outcome'), outcome);
}

describe('MarketplacePaymentStatusCard: seller resolution of a USDT payment in manual review', () => {
  setupFixedDateLocale();

  beforeEach(() => {
    vi.mocked(CommerceController.resolveBitcoinPayment).mockReset();
  });

  it.each([
    ['en-US', /recorded by the seller/i, /does not check it on Arbitrum/i, /verified|confirmed on arbitrum/i],
    [
      'pt-BR',
      /vendedor registra/i,
      /não verifica o reembolso/i,
      /(?:verificad[oa]|confirmad[oa]) (?:na rede |n[ao] )?Arbitrum/i,
    ],
    [
      'pt-PT',
      /vendedor regista/i,
      /não verifica o reembolso/i,
      /(?:verificad[oa]|confirmad[oa]) (?:na rede |n[ao] )?Arbitrum/i,
    ],
    [
      'es',
      /vendedor ha registrado/i,
      /no lo comprueba en Arbitrum/i,
      /(?:verificad[oa]|confirmad[oa]) en (?:la red )?Arbitrum/i,
    ],
    ['tr', /satıcı.+kaydeder/iu, /Arbitrum üzerinden kontrol etmez/iu, /Arbitrum.{0,35}(?:doğrulandı|onaylandı)/iu],
    [
      'id',
      /penjual mencatat/i,
      /tidak memverifikasinya di Arbitrum/i,
      /(?:terverifikasi|dikonfirmasi|diverifikasi) di (?:jaringan )?Arbitrum/i,
    ],
  ] as const)(
    'never presents a manual resolution as an on-chain check in %s',
    async (locale, recorded, unchecked, falseClaim) => {
      const { default: messages } = await import(`../../../../messages/${locale}.json`);
      const actual = await vi.importActual<typeof intl>('next-intl');
      const translations = vi.spyOn(intl, 'useTranslations').mockImplementation(actual.useTranslations);
      const language = vi.spyOn(intl, 'useLocale').mockReturnValue(locale);
      const wrapper = ({ children }: PropsWithChildren) => (
        <intl.NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
          {children}
        </intl.NextIntlClientProvider>
      );
      const text = actual.createTranslator({ locale, messages, namespace: 'PaymentDetails' });
      const expectLocalizedClaim = (element: HTMLElement, expected: string) => {
        expect(element).toHaveTextContent(expected);
        expect(element).not.toHaveTextContent(falseClaim);
        expect(element).not.toHaveTextContent(/verified on Arbitrum|confirmed on Arbitrum/i);
        if (locale !== 'en-US')
          expect(element).not.toHaveTextContent(/the buyer|the seller|your (?:USDT )?payment|the provider/i);
      };
      try {
        const buyer = renderCard(reviewFixtures(), { isBuyer: true }, wrapper);
        expectLocalizedClaim(screen.getByTestId('payment-manual-review-copy'), messages.PaymentDetails.buyerMismatch);
        buyer.unmount();
        for (const basis of ['seller_unresponsive', 'seller_attestation', null] as const) {
          for (const isBuyer of [true, false]) {
            const closed = renderCard(abandonedFixtures(basis), { isBuyer }, wrapper);
            expectLocalizedClaim(
              screen.getByTestId('payment-review-abandoned'),
              text(isBuyer ? 'abandonedBuyer' : 'abandonedSeller', { basis: basis ?? 'other' }),
            );
            expectLocalizedClaim(
              screen.getByTestId('usdt-phase-copy'),
              isBuyer ? messages.PaymentDetails.buyer_abandoned : messages.PaymentDetails.seller_abandoned,
            );
            closed.unmount();
          }
        }
        for (const destination of [false, true]) {
          const view = renderCard(reviewFixtures({ destination }), { isBuyer: false }, wrapper);
          await userEvent
            .setup()
            .selectOptions(screen.getByLabelText(messages.MarketplacePaymentStatusCard.outcome), 'refunded');
          const panel = screen.getByTestId('seller-usdt-resolution');
          expect(panel).toHaveTextContent(
            `${messages.MarketplacePaymentStatusCard.thisPaymentIsHeldForManualReviewChoose} ${messages.MarketplacePaymentStatusCard.nothingHereIsCheckedOnArbitrum}`,
          );
          expect(panel).not.toHaveTextContent(falseClaim);
          expect(panel).not.toHaveTextContent(/verified|confirmed on Arbitrum|bitcoin|\bsats\b/i);
          expect(screen.getByTestId('usdt-resolution-recorded-note')).toHaveTextContent(recorded);
          expect(screen.getByTestId('usdt-resolution-recorded-note')).toHaveTextContent(unchecked);
          if (destination) {
            expect(screen.getByTestId('arbiscan-address-link')).toHaveTextContent(messages.ArbiscanLookup.address);
            expect(panel).toHaveTextContent(messages.CommerceFlow.refundHint);
          } else {
            expect(panel).toHaveTextContent(messages.CommerceFlow.refundAddressMissing);
          }
          view.unmount();
        }
      } finally {
        language.mockRestore();
        translations.mockRestore();
      }
    },
  );

  it('offers the seller the resolution panel with the total beside its parity USDT amount', () => {
    renderCard(reviewFixtures());

    expect(screen.getByTestId('seller-usdt-resolve-prompt')).toHaveTextContent('Resolve USDT payment review');
    expect(screen.getByTestId('usdt-resolution-total')).toHaveTextContent('$137.00 · 137.000000 USDT');
    expect(screen.getByRole('option', { name: 'Paid' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Refunded' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Abandoned' })).toBeInTheDocument();
    expect(screen.queryByText('Resolve Bitcoin payment review')).not.toBeInTheDocument();
  });

  it('says that the payment disappeared, and still offers every outcome', () => {
    renderCard(reviewFixtures({ orderOverrides: { paykitObservation: { asset: 'USDT', disappeared: true } } }));

    expect(screen.getByText('Payment disappeared').nextElementSibling).toHaveTextContent(/^Yes$/);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Paid',
      'Refunded',
      'Abandoned',
    ]);
  });

  it.each([{ asset: 'USDT', disappeared: false }, null])(
    'says nothing about a payment that is still there (%o)',
    (paykitObservation) => {
      renderCard(reviewFixtures({ orderOverrides: { paykitObservation } }));

      expect(screen.queryByText('Payment disappeared')).not.toBeInTheDocument();
    },
  );

  it('keys on the order asset: a USDT order stays resolvable whatever the new-offer flag says', () => {
    renderCard(reviewFixtures({ orderOverrides: { paymentMethod: null } }));

    expect(screen.getByTestId('seller-usdt-resolution')).toBeInTheDocument();
  });

  it('never shows the resolution to the buyer, who only sees the review copy', () => {
    renderCard(reviewFixtures(), { isBuyer: true });

    expect(screen.queryByTestId('seller-usdt-resolution')).not.toBeInTheDocument();
    expect(screen.getByTestId('payment-manual-review-copy')).toBeInTheDocument();
  });

  it.each([
    [
      'a payment that is not in manual review',
      () => ({ payment: createPaymentFixture('confirmed', { adapter: 'paykit' }) }),
    ],
    ['a non-Paykit payment', () => ({ payment: createPaymentFixture('manual_review', { adapter: 'locks' }) })],
  ])('shows nothing for %s', (_label, override) => {
    renderCard({ ...reviewFixtures(), ...override() });

    expect(screen.queryByTestId('seller-usdt-resolution')).not.toBeInTheDocument();
  });

  it('shows nothing outside the durable service', () => {
    renderCard(reviewFixtures(), { adapterMode: 'sandbox' });

    expect(screen.queryByTestId('seller-usdt-resolution')).not.toBeInTheDocument();
  });

  it('resolves a Bitcoin payment in the same form, with nothing about USDT', async () => {
    vi.mocked(CommerceController.resolveBitcoinPayment).mockResolvedValue({} as never);
    const user = userEvent.setup();
    const payment = createPaymentFixture('manual_review', {
      adapter: 'paykit',
      confirmations: 0,
      manualReviewEnteredAt: '2026-10-09T15:00:00.000Z',
    });
    const order = createOrderFixture('pending_payment', {
      paymentId: payment.id,
      paymentMethod: 'bitcoin',
      paykitObservation: { disappeared: true },
    });
    const { container } = renderCard({ order, payment });

    expect(screen.getByRole('region', { name: 'Resolve Bitcoin payment review' })).toHaveTextContent(
      'This payment is held for manual review. Choose an outcome; the marketplace remains the authority.',
    );
    expect(screen.getByText('Manual review entered').nextElementSibling).toHaveTextContent('Oct 9, 2026, 3:00 PM');
    // The service keeps this mark current only for USDT.
    expect(screen.queryByText('Payment disappeared')).not.toBeInTheDocument();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Paid',
      'Refunded',
      'Abandoned',
    ]);

    await chooseOutcome('refunded');
    expect(screen.getByTestId('bitcoin-resolution-refund')).toContainElement(
      screen.getByText('Enter a printable ASCII refund reference from 1 to 64 characters.'),
    );
    const resolve = screen.getByRole('button', { name: 'Resolve payment' });
    expect(resolve).toBeDisabled();
    // The submitted reference is trimmed, so one of only spaces is none.
    await user.type(screen.getByLabelText('External refund reference (required)'), '   ');
    expect(screen.getByTestId('bitcoin-resolution-reference-error')).toBeInTheDocument();
    expect(resolve).toBeDisabled();

    await user.type(screen.getByLabelText('External refund reference (required)'), 'refund-1');
    expect(screen.queryByTestId('bitcoin-resolution-reference-error')).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent(/USDT|Arbitrum/);
    await user.click(resolve);

    await waitFor(() => expect(CommerceController.resolveBitcoinPayment).toHaveBeenCalledTimes(1));
    expect(CommerceController.resolveBitcoinPayment).toHaveBeenCalledWith(
      order.id,
      { outcome: 'refunded', reason: '', externalRefundReference: 'refund-1' },
      expect.any(String),
    );
  });

  it('hides Paid when the seller must return the money', () => {
    renderCard(reviewFixtures({ reviewReason: 'refund_required' }));

    expect(screen.queryByRole('option', { name: 'Paid' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Refunded' })).toBeInTheDocument();
  });

  it('starts a mandatory refund at Refunded, with its fields open', () => {
    renderCard(reviewFixtures({ reviewReason: 'refund_required' }));

    expect(screen.getByLabelText('Outcome')).toHaveValue('refunded');
    expect(screen.getByTestId('usdt-resolution-refund')).toBeInTheDocument();
  });

  const gone = { paykitObservation: { asset: 'USDT', disappeared: true } } as const;

  it('does not ask for a refund by itself when the payment has disappeared', () => {
    renderCard(reviewFixtures({ reviewReason: 'refund_required', orderOverrides: gone }));

    expect(screen.getByLabelText('Outcome')).toHaveValue('abandoned');
    expect(screen.getByRole('option', { name: 'Refunded' })).toBeInTheDocument();
    expect(screen.queryByTestId('usdt-resolution-refund')).not.toBeInTheDocument();
  });

  const asksForMoney = /Return the received USDT|Return it|Send it from Bitkit|Send this refund|Send the refund/;
  const closedFixtures = (orderOverrides: Partial<ReturnType<typeof createOrderFixture>>) => {
    const { order, payment } = abandonedFixtures('seller_unresponsive', {
      refundDestination: CONFIRMED_DESTINATION,
      ...orderOverrides,
    });
    return { order, payment: { ...payment, reviewReason: 'refund_required' as const } };
  };

  // The seller's order page shows the card with the refund address panel under it.
  const renderBoth = (fixtures: ReturnType<typeof reviewFixtures>) =>
    renderCard(fixtures, {}, ({ children }) => (
      <>
        {children}
        <MarketplaceUsdtRefundAddress {...fixtures} isBuyer={false} actOnOrder={vi.fn(async () => true)} />
      </>
    ));

  it('asks the seller for no money while the payment in review is gone', () => {
    const { container } = renderBoth(reviewFixtures({ reviewReason: 'refund_required', orderOverrides: gone }));

    expect(screen.getByTestId('usdt-refund-seller')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(asksForMoney);
    expect(screen.queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();
  });

  it('asks the seller for no money once the review of a gone payment closed as abandoned', () => {
    const { container } = renderBoth(closedFixtures(gone));

    expect(screen.getByTestId('usdt-payment-summary')).toBeInTheDocument();
    expect(screen.getByTestId('usdt-refund-seller')).toBeInTheDocument();
    expect(screen.getByTestId('payment-review-abandoned')).toHaveTextContent('Check your wallet for a transfer');
    expect(screen.queryByText('Refund due')).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent(asksForMoney);
    expect(screen.queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();
  });

  it('still asks the seller to return a payment in review that is there', () => {
    const { container } = renderCard(reviewFixtures({ reviewReason: 'refund_required' }));

    expect(container).toHaveTextContent('Return the received USDT');
  });

  it('still asks the seller to return a payment that is there once its review closed', () => {
    const { container } = renderBoth(closedFixtures({}));

    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent('Return it to the refund address');
    expect(screen.getByTestId('payment-review-abandoned')).toHaveTextContent('Return it to the buyer');
    expect(screen.getByTestId('usdt-refund-amount')).toBeInTheDocument();
    expect(container).toHaveTextContent('Send this refund from Bitkit');
    expect(screen.getByText('Refund due')).toBeInTheDocument();
  });

  it('shows the refund of a paid order that is returned later, whatever an old disappeared mark says', () => {
    const { order } = createUsdtOrderFixture('final', {
      state: 'return_received',
      refundDestination: CONFIRMED_DESTINATION,
      ...gone,
    });
    const payment = createPaymentFixture('confirmed', { adapter: 'paykit', resolutionOutcome: 'paid' });
    const { container } = renderBoth({ order, payment });

    expect(screen.getByTestId('usdt-refund-amount')).toBeInTheDocument();
    expect(container).toHaveTextContent('Send this refund from Bitkit');
  });

  it('keeps asking for a Bitcoin refund, whatever an old disappeared mark says', () => {
    const payment = createPaymentFixture('manual_review', {
      adapter: 'paykit',
      reviewReason: 'refund_required',
      manualReviewEnteredAt: '2026-10-09T15:00:00.000Z',
    });
    const order = createOrderFixture('pending_payment', { paymentId: payment.id, paymentMethod: 'bitcoin', ...gone });
    const { container } = renderCard({ order, payment });

    expect(container).toHaveTextContent('Return the observed bitcoin');
    expect(screen.getByLabelText('Outcome')).toHaveValue('refunded');
  });

  it("keeps the buyer's sentence while the payment is gone", () => {
    const fixtures = reviewFixtures({ reviewReason: 'refund_required', orderOverrides: gone });
    const { container } = renderCard(fixtures, { isBuyer: true });

    expect(container).toHaveTextContent('The seller must return your funds');
  });

  it("keeps the buyer's sentences after the review of a gone payment closed", () => {
    renderCard(closedFixtures(gone), { isBuyer: true });

    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent('The seller returns it');
    expect(screen.getByTestId('payment-review-abandoned')).toHaveTextContent('The seller owes it back to you');
    expect(screen.getByText('Refund due')).toBeInTheDocument();
  });

  it.each([
    ['leaves Refunded, which it chose itself,', 'nothing', 'abandoned'],
    ["keeps the seller's own Refunded", 'the outcome', 'refunded'],
    ["keeps a Refunded that holds the seller's refund reference", 'a reference', 'refunded'],
  ] as const)('%s when the payment disappears while the form is open', async (_case, filled, outcome) => {
    const seen = reviewFixtures({ reviewReason: 'refund_required' });
    const view = renderCard(seen);
    if (filled === 'the outcome') {
      await chooseOutcome('abandoned');
      await chooseOutcome('refunded');
    }
    if (filled === 'a reference') {
      await userEvent.type(screen.getByLabelText(/transaction hash/i), `0x${'ab'.repeat(32)}`);
    }
    const { order } = createUsdtOrderFixture('final', { refundDestination: CONFIRMED_DESTINATION, ...gone });
    view.rerender(
      <MarketplacePaymentStatusCard
        order={order}
        payment={seen.payment}
        isBuyer={false}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={vi.fn()}
      />,
    );

    expect(screen.getByLabelText('Outcome')).toHaveValue(outcome);
  });

  const card = (fixtures: ReturnType<typeof reviewFixtures>) => (
    <MarketplacePaymentStatusCard
      {...fixtures}
      isBuyer={false}
      adapterMode="transaction-service"
      advancePayment={async () => false}
      onPaymentChanged={vi.fn()}
    />
  );
  const bothRailsUnknown = {
    paykitObservation: { asset: 'USDT', paidRails: ['BTC', 'USDT'], paidRailUnknown: true },
  };

  it('sends nothing for a chosen Refunded that a refresh takes away, until the seller picks again', async () => {
    vi.mocked(CommerceController.resolveBitcoinPayment).mockResolvedValue({} as never);
    const user = userEvent.setup();
    const view = renderCard(reviewFixtures());
    await chooseOutcome('refunded');
    await user.type(screen.getByLabelText(/transaction hash/i), `0x${'ab'.repeat(32)}`);
    await user.type(screen.getByLabelText('Reason (optional)'), 'Payment returned to buyer');

    view.rerender(card(reviewFixtures({ orderOverrides: bothRailsUnknown })));

    expect(screen.getByLabelText('Outcome')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Resolve payment' }));
    expect(CommerceController.resolveBitcoinPayment).not.toHaveBeenCalled();

    await chooseOutcome('paid');
    await user.click(screen.getByRole('button', { name: 'Resolve payment' }));
    expect(CommerceController.resolveBitcoinPayment).toHaveBeenCalledWith(
      expect.any(String),
      { outcome: 'paid', reason: 'Payment returned to buyer' },
      expect.any(String),
    );
  });

  it.each([
    ['a Paid the seller picked', true, {}],
    ['the Paid the form showed beside a typed reason', false, {}],
  ])('leaves no outcome when a refresh takes away %s', async (_case, picks) => {
    const view = renderCard(reviewFixtures());
    if (picks) {
      await chooseOutcome('abandoned');
      await chooseOutcome('paid');
    } else {
      await userEvent.type(screen.getByLabelText('Reason (optional)'), 'Checked in Bitkit');
    }

    view.rerender(card(reviewFixtures({ reviewReason: 'refund_required' })));

    expect(screen.getByLabelText('Outcome')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Resolve payment' })).toBeDisabled();
  });

  it('keeps Refunded while the seller retypes a reference for a payment that has disappeared', async () => {
    const user = userEvent.setup();
    const view = renderCard(reviewFixtures({ reviewReason: 'refund_required' }));
    await user.type(screen.getByLabelText(/transaction hash/i), '0xab');

    view.rerender(card(reviewFixtures({ reviewReason: 'refund_required', orderOverrides: gone })));
    await user.clear(screen.getByLabelText(/transaction hash/i));

    expect(screen.getByLabelText('Outcome')).toHaveValue('refunded');
    expect(screen.getByRole('button', { name: 'Resolve payment' })).toBeDisabled();
  });

  it.each([
    ['amount_mismatch', 'paid'],
    ['refund_required', 'abandoned'],
  ] as const)('offers no refund for a %s payment made on both rails, and starts at %s', (reviewReason, outcome) => {
    renderCard(
      reviewFixtures({
        reviewReason,
        orderOverrides: { paykitObservation: { asset: 'USDT', paidRailUnknown: true } },
      }),
    );

    expect(screen.queryByRole('option', { name: 'Refunded' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Outcome')).toHaveValue(outcome);
    expect(screen.getByRole('button', { name: 'Resolve payment' })).toBeEnabled();
  });

  it('shows the refund amount and the buyer address, and says the refund is recorded by the seller', async () => {
    renderCard(reviewFixtures());
    await chooseOutcome('refunded');

    expect(screen.getByTestId('usdt-resolution-address')).toHaveTextContent(REFUND_FIXTURE_ADDRESS);
    expect(screen.getByRole('link', { name: 'Look up address on Arbiscan' })).toHaveAttribute(
      'href',
      `https://arbiscan.io/address/${REFUND_FIXTURE_ADDRESS.toLowerCase()}`,
    );
    expect(screen.getByTestId('usdt-resolution-refund')).toHaveTextContent('Refund to send');
    expect(screen.getByTestId('usdt-resolution-refund')).toHaveTextContent('$137.00 · 137.000000 USDT');
    expect(screen.getByTestId('usdt-resolution-recorded-note')).toHaveTextContent(
      'The refund is recorded by the seller with this transaction hash. The Shop does not check it on Arbitrum.',
    );
    expect(screen.getByTestId('seller-usdt-resolution')).not.toHaveTextContent(/verified|confirmed on arbitrum/i);
    expect(screen.getByLabelText(/Arbitrum transaction hash/)).toBeInTheDocument();
  });

  it('blocks a refund until the reference is an Arbitrum transaction hash, then sends it lowercase', async () => {
    vi.mocked(CommerceController.resolveBitcoinPayment).mockResolvedValue({} as never);
    const onPaymentChanged = vi.fn();
    const user = userEvent.setup();
    renderCard(reviewFixtures(), { onPaymentChanged });
    await chooseOutcome('refunded');
    const resolve = screen.getByRole('button', { name: 'Resolve payment' });

    expect(screen.getByTestId('usdt-resolution-reference-error')).toHaveTextContent(HASH_COPY);
    expect(resolve).toBeDisabled();

    await user.type(screen.getByLabelText(/Arbitrum transaction hash/), 'tx-contract-refund');
    expect(resolve).toBeDisabled();

    await user.clear(screen.getByLabelText(/Arbitrum transaction hash/));
    await user.type(
      screen.getByLabelText(/Arbitrum transaction hash/),
      USDT_RESOLVE_TX_HASH.toUpperCase().replace('0X', '0x'),
    );
    expect(screen.queryByTestId('usdt-resolution-reference-error')).not.toBeInTheDocument();
    expect(resolve).toBeEnabled();
    await user.type(screen.getByLabelText('Reason (optional)'), 'Returned the late payment');
    await user.click(resolve);

    await waitFor(() => expect(CommerceController.resolveBitcoinPayment).toHaveBeenCalledTimes(1));
    expect(CommerceController.resolveBitcoinPayment).toHaveBeenCalledWith(
      expect.any(String),
      { outcome: 'refunded', reason: 'Returned the late payment', externalRefundReference: USDT_RESOLVE_TX_HASH },
      expect.any(String),
    );
    await waitFor(() => expect(onPaymentChanged).toHaveBeenCalled());
  });

  it('asks the seller to wait for the buyer address instead of letting a refund be recorded without one', async () => {
    const user = userEvent.setup();
    renderCard(reviewFixtures({ destination: false }));
    await chooseOutcome('refunded');
    await user.type(screen.getByLabelText(/Arbitrum transaction hash/), USDT_RESOLVE_TX_HASH);

    expect(screen.getByTestId('usdt-resolution-no-address')).toHaveTextContent(NO_ADDRESS_COPY);
    expect(screen.queryByTestId('usdt-resolution-address')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolve payment' })).toBeDisabled();
  });

  it.each(['paid', 'abandoned'] as const)('resolves %s with no reference and no address', async (outcome) => {
    vi.mocked(CommerceController.resolveBitcoinPayment).mockResolvedValue({} as never);
    const user = userEvent.setup();
    renderCard(reviewFixtures({ destination: false }));
    await chooseOutcome(outcome);

    expect(screen.queryByTestId('usdt-resolution-refund')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Resolve payment' }));

    await waitFor(() => expect(CommerceController.resolveBitcoinPayment).toHaveBeenCalledTimes(1));
    expect(CommerceController.resolveBitcoinPayment).toHaveBeenCalledWith(
      expect.any(String),
      { outcome, reason: '', externalRefundReference: undefined },
      expect.any(String),
    );
  });

  it('shows the service refusal of a reference in USDT terms', async () => {
    vi.mocked(CommerceController.resolveBitcoinPayment).mockRejectedValue(
      Err.client(ClientErrorCode.BAD_REQUEST, 'static', {
        service: ErrorService.Marketplace,
        operation: 'resolveBitcoinPayment',
        context: { statusCode: 422, reason: 'invalid_refund_reference' },
      }),
    );
    const user = userEvent.setup();
    renderCard(reviewFixtures());
    await chooseOutcome('refunded');
    await user.type(screen.getByLabelText(/Arbitrum transaction hash/), USDT_RESOLVE_TX_HASH);
    await user.click(screen.getByRole('button', { name: 'Resolve payment' }));

    expect(await screen.findByText(HASH_COPY, { selector: '#usdt-resolution-error' })).toBeInTheDocument();
  });

  it('shows the refusal that the buyer has not confirmed an address', async () => {
    vi.mocked(CommerceController.resolveBitcoinPayment).mockRejectedValue(
      Err.client(ClientErrorCode.CONFLICT, 'static', {
        service: ErrorService.Marketplace,
        operation: 'resolveBitcoinPayment',
        context: { statusCode: 409, reason: 'refund_destination_required' },
      }),
    );
    const user = userEvent.setup();
    renderCard(reviewFixtures());
    await chooseOutcome('refunded');
    await user.type(screen.getByLabelText(/Arbitrum transaction hash/), USDT_RESOLVE_TX_HASH);
    await user.click(screen.getByRole('button', { name: 'Resolve payment' }));

    expect(await screen.findByText(NO_ADDRESS_COPY, { selector: '#usdt-resolution-error' })).toBeInTheDocument();
  });

  it.each([
    ['USDT', {}, /Arbitrum transaction hash/, USDT_RESOLVE_TX_HASH],
    [
      'Paykit without a known asset',
      { paymentAsset: null, paymentMethod: 'paykit' },
      /External refund reference/,
      'tx-1',
    ],
  ] as const)(
    'takes Abandoned right after a refused refund of a payment the Shop has no record of (%s)',
    async (_name, orderOverrides, referenceLabel, reference) => {
      vi.mocked(CommerceController.resolveBitcoinPayment)
        .mockResolvedValue({} as never)
        .mockRejectedValueOnce(
          Err.client(ClientErrorCode.CONFLICT, 'static', {
            service: ErrorService.Marketplace,
            operation: 'resolveBitcoinPayment',
            context: { statusCode: 409, reason: 'refund_payment_unknown' },
          }),
        );
      const user = userEvent.setup();
      renderCard(reviewFixtures({ orderOverrides }));
      await chooseOutcome('refunded');
      await user.type(screen.getByLabelText(referenceLabel), reference);
      await user.click(screen.getByRole('button', { name: 'Resolve payment' }));

      expect(
        await screen.findByText(
          "The Shop has no record of this payment, so it can't record a refund. If you received it and haven't returned it yet, return it from your own wallet and choose Abandoned.",
        ),
      ).toBeInTheDocument();

      await chooseOutcome('abandoned');
      await user.click(screen.getByRole('button', { name: 'Resolve payment' }));

      await waitFor(() => expect(CommerceController.resolveBitcoinPayment).toHaveBeenCalledTimes(2));
      expect(CommerceController.resolveBitcoinPayment).toHaveBeenLastCalledWith(
        expect.any(String),
        { outcome: 'abandoned', reason: '', externalRefundReference: undefined },
        expect.any(String),
      );
    },
  );
});

describe('MarketplacePaymentStatusCard: a USDT review that ended abandoned', () => {
  it.each([true, false])('says the money arrived and is owed back, never that it is awaited (buyer: %s)', (isBuyer) => {
    renderCard(abandonedFixtures('seller_unresponsive'), { isBuyer });

    expect(screen.getByTestId('payment-review-abandoned')).toHaveTextContent(
      isBuyer
        ? 'Your payment arrived, but its review closed after seven days without the seller’s decision, so the order was cancelled. The seller owes it back to you.'
        : 'The buyer’s payment arrived, but its review closed after seven days without the seller’s decision, so the order was cancelled. Return it to the buyer and record the refund.',
    );
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(/received but not applied/);
    expect(screen.queryByText(/before a verified payment arrived/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Waiting for (your|the buyer's) USDT payment/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('usdt-amount-due')).not.toBeInTheDocument();
  });

  it('names the seller when the seller closed the review', () => {
    renderCard(abandonedFixtures('seller_attestation'), { isBuyer: true });
    expect(screen.getByTestId('payment-review-abandoned')).toHaveTextContent(
      'the seller closed its review without completing the order',
    );
  });

  it('says nothing about who closed the review when the projection does not say', () => {
    renderCard(abandonedFixtures(null), { isBuyer: true });
    expect(screen.getByTestId('payment-review-abandoned')).toHaveTextContent(
      'Your payment arrived, but its review was closed without completing the order',
    );
    expect(screen.getByTestId('payment-review-abandoned')).not.toHaveTextContent(/the seller closed/);
  });

  it('stops asking for an address once the buyer confirmed one', () => {
    renderCard(abandonedFixtures('seller_unresponsive', { refundDestination: CONFIRMED_DESTINATION }), {
      isBuyer: true,
    });
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(/returns it to the refund address you confirmed/);
    expect(screen.queryByText(/Confirm a refund address/)).not.toBeInTheDocument();
  });

  it('reads as refunded once the seller recorded the refund, not as owed or unpaid', () => {
    renderCard(
      abandonedFixtures('seller_unresponsive', {
        state: 'refunded_external',
        refundDestination: CONFIRMED_DESTINATION,
        externalRefund: {
          amountMinor: 13_600,
          transactionId: USDT_RESOLVE_TX_HASH,
          recordedAt: '2026-10-28T19:00:00.000Z',
        },
      }),
      { isBuyer: true },
    );
    expect(screen.getByText('Refunded')).toBeInTheDocument();
    expect(screen.queryByText('Refund due')).not.toBeInTheDocument();
    expect(screen.queryByTestId('payment-review-abandoned')).not.toBeInTheDocument();
    expect(screen.queryByText(/before a verified payment arrived/)).not.toBeInTheDocument();
    expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(/recorded its refund/);
  });

  it('shows what an underpaid transfer sent, never the quote as paid', () => {
    renderCard(
      abandonedFixtures('seller_unresponsive', {
        paykitObservation: { asset: 'USDT', observedUnits: 136_000_000, amountMatched: false },
      }),
      { isBuyer: true },
    );
    expect(screen.getByTestId('usdt-paid-as')).toHaveTextContent('136.000000 USDT received');
    expect(screen.queryByText(/paid as 137/)).not.toBeInTheDocument();
  });
});
