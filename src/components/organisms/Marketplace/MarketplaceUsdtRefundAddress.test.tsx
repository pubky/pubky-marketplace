import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import type { MarketplaceOrder } from '@/services/marketplace/marketplace';
import { createOrderFixture, createPaymentFixture, createUsdtOrderFixture } from '@/test/fixtures/commerce/orders';
import {
  REFUND_FIXTURE_ADDRESS,
  REFUND_FIXTURE_OTHER_ADDRESS,
  REFUND_FIXTURE_TX_HASH,
} from '@/test/fixtures/commerce/usdt-refund.wire';
import { MarketplaceUsdtRefundAddress } from './MarketplaceUsdtRefundAddress';

vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));

// The Paykit lookup reads homeservers; it finds nothing unless a test says otherwise.
beforeEach(() => {
  vi.spyOn(CommerceController, 'fetchBuyerPaykitUsdtAddress').mockResolvedValue(null);
});

const destination = {
  address: REFUND_FIXTURE_ADDRESS,
  network: 'arbitrum-one' as const,
  asset: 'USDT' as const,
  source: 'buyer_entered',
  confirmedAt: '2026-10-09T16:00:00.000Z',
};

function renderPanel(
  order: MarketplaceOrder,
  { isBuyer = true, paymentInReview = false, reviewAbandoned = false, actOnOrder = vi.fn(async () => true) } = {},
) {
  const view = render(
    <MarketplaceUsdtRefundAddress
      order={order}
      isBuyer={isBuyer}
      payment={
        paymentInReview
          ? createPaymentFixture('manual_review')
          : reviewAbandoned
            ? createPaymentFixture('expired', { resolutionOutcome: 'abandoned' })
            : null
      }
      actOnOrder={actOnOrder}
    />,
  );
  return { ...view, actOnOrder };
}

describe('MarketplaceUsdtRefundAddress — buyer', () => {
  it('renders nothing for Bitcoin and PayPal orders, whatever their state', () => {
    for (const paymentMethod of ['bitcoin', 'paypal'] as const) {
      for (const state of ['paid', 'return_approved', 'cancelled', 'refunded_external'] as const) {
        const { container, unmount } = renderPanel(createOrderFixture(state, { paymentMethod }));
        expect(container).toBeEmptyDOMElement();
        unmount();
      }
    }
  });

  it('renders nothing before the USDT payment settled', () => {
    const { container } = renderPanel(createUsdtOrderFixture('pending_payment'));
    expect(container).toBeEmptyDOMElement();
  });

  it('confirms another Arbitrum address after the exchange warning and network confirmation', async () => {
    const { actOnOrder } = renderPanel(createUsdtOrderFixture('return_approved'));
    const user = userEvent.setup();

    expect(screen.getByText(/Confirm your refund address so the seller can refund you/)).toBeInTheDocument();
    expect(screen.getByTestId('usdt-refund-network-warning')).toHaveTextContent(
      'If this is an exchange deposit address, check that the exchange accepts USDT on Arbitrum One. Funds sent on the wrong network can be lost.',
    );
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();

    await user.type(screen.getByLabelText('Arbitrum One USDT address'), REFUND_FIXTURE_ADDRESS);
    await user.click(screen.getByRole('button', { name: 'Confirm refund address' }));
    expect(await screen.findByText('Confirm that this address accepts USDT on Arbitrum One.')).toBeInTheDocument();
    expect(actOnOrder).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: 'This address accepts USDT on Arbitrum One' }));
    await user.click(screen.getByRole('button', { name: 'Confirm refund address' }));
    await waitFor(() =>
      expect(actOnOrder).toHaveBeenCalledWith(
        expect.objectContaining({ state: 'return_approved' }),
        'refund.confirm_destination',
        {
          address: REFUND_FIXTURE_ADDRESS,
        },
      ),
    );
  });

  it('shows an invalid address as an error and sends nothing', async () => {
    const { actOnOrder } = renderPanel(createUsdtOrderFixture('paid'));
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Arbitrum One USDT address'), '0x1234');
    await user.click(screen.getByRole('checkbox', { name: 'This address accepts USDT on Arbitrum One' }));
    await user.click(screen.getByRole('button', { name: 'Confirm refund address' }));

    expect(await screen.findByText("That isn't a valid Arbitrum address. Check it and try again.")).toBeInTheDocument();
    expect(actOnOrder).not.toHaveBeenCalled();
  });

  it('offers the paying address as a choice only when the service projects it', async () => {
    const { actOnOrder } = renderPanel(
      createUsdtOrderFixture('paid', { paymentAddress: REFUND_FIXTURE_OTHER_ADDRESS }),
    );
    const user = userEvent.setup();

    const payingAddress = screen.getByRole('radio', { name: 'Send it back to the address I paid from' });
    expect(payingAddress).toBeChecked();
    expect(payingAddress).toHaveAccessibleDescription(REFUND_FIXTURE_OTHER_ADDRESS);
    expect(screen.queryByLabelText('Arbitrum One USDT address')).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Send it to another Arbitrum One USDT address' }));
    expect(screen.getByLabelText('Arbitrum One USDT address')).toBeInTheDocument();
    const addressText = screen.getByText(REFUND_FIXTURE_OTHER_ADDRESS);
    const selection = window.getSelection()!;
    selection.selectAllChildren(addressText);
    fireEvent.click(addressText);
    expect(payingAddress).not.toBeChecked();
    expect(selection.toString()).toBe(REFUND_FIXTURE_OTHER_ADDRESS);
    selection.removeAllRanges();
    await user.click(addressText);
    expect(payingAddress).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'This address accepts USDT on Arbitrum One' }));
    await user.click(screen.getByRole('button', { name: 'Confirm refund address' }));
    await waitFor(() =>
      expect(actOnOrder).toHaveBeenCalledWith(expect.anything(), 'refund.confirm_destination', {
        address: REFUND_FIXTURE_OTHER_ADDRESS,
      }),
    );
  });

  it('shows the confirmed address and lets the buyer change it until a refund is recorded', async () => {
    const { actOnOrder } = renderPanel(createUsdtOrderFixture('return_approved', { refundDestination: destination }));
    const user = userEvent.setup();

    expect(screen.getByTestId('usdt-refund-destination')).toHaveTextContent(REFUND_FIXTURE_ADDRESS);
    expect(screen.getByTestId('usdt-refund-destination')).toHaveTextContent('confirmed Oct 9, 2026');
    expect(screen.getByText(/Your refund address is confirmed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm refund address' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Change address' }));
    expect(screen.getByLabelText('Arbitrum One USDT address')).toHaveValue(REFUND_FIXTURE_ADDRESS);
    await user.clear(screen.getByLabelText('Arbitrum One USDT address'));
    await user.type(screen.getByLabelText('Arbitrum One USDT address'), REFUND_FIXTURE_OTHER_ADDRESS);
    await user.click(screen.getByRole('checkbox', { name: 'This address accepts USDT on Arbitrum One' }));
    await user.click(screen.getByRole('button', { name: 'Confirm refund address' }));
    await waitFor(() =>
      expect(actOnOrder).toHaveBeenCalledWith(expect.anything(), 'refund.confirm_destination', {
        address: REFUND_FIXTURE_OTHER_ADDRESS,
      }),
    );
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument());
  });

  it('locks the address once the seller recorded a refund', () => {
    renderPanel(
      createUsdtOrderFixture('refunded_external', {
        refundDestination: destination,
        externalRefund: {
          amountMinor: 13_700,
          transactionId: REFUND_FIXTURE_TX_HASH,
          recordedAt: '2026-10-10T10:00:00.000Z',
        },
      }),
    );
    expect(screen.getByText(/locked in because the seller has recorded a refund/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change address' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm refund address' })).not.toBeInTheDocument();
  });

  it('is offered while a USDT payment is in manual review', () => {
    renderPanel(createUsdtOrderFixture('pending_payment'), { paymentInReview: true });
    expect(screen.getByTestId('usdt-refund-buyer')).toBeInTheDocument();
  });

  it('stays offered once the review ended abandoned and the order was cancelled', () => {
    const cancelled = { ...createUsdtOrderFixture('cancelled'), receiptId: null };
    const { container, unmount } = renderPanel(cancelled);
    expect(container).toBeEmptyDOMElement();
    unmount();
    renderPanel(cancelled, { reviewAbandoned: true });
    expect(screen.getByTestId('usdt-refund-buyer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm refund address' })).toBeInTheDocument();
  });
});

describe('MarketplaceUsdtRefundAddress — seller', () => {
  it('shows nothing on a plain paid order and waits for the buyer once a refund is due', () => {
    const { container, rerender } = renderPanel(createUsdtOrderFixture('paid'), { isBuyer: false });
    expect(container).toBeEmptyDOMElement();

    rerender(
      <MarketplaceUsdtRefundAddress
        order={createUsdtOrderFixture('return_received')}
        isBuyer={false}
        actOnOrder={vi.fn(async () => true)}
      />,
    );
    expect(screen.getByTestId('usdt-refund-seller')).toHaveTextContent(
      "Waiting for the buyer's refund address. You can record the refund once they confirm it.",
    );
    expect(screen.queryByTestId('usdt-refund-destination')).not.toBeInTheDocument();
  });

  it('shows the confirmed address, the USDT amount at parity and a Bitkit instruction', () => {
    renderPanel(createUsdtOrderFixture('return_received', { refundDestination: destination }), { isBuyer: false });

    const panel = screen.getByTestId('usdt-refund-seller');
    expect(panel).toHaveTextContent(REFUND_FIXTURE_ADDRESS);
    expect(panel).toHaveTextContent('Send this refund from Bitkit, then record the Arbitrum transaction hash');
    expect(screen.getByTestId('usdt-refund-amount')).toHaveTextContent('Refund amount: 137.000000 USDT');
    expect(screen.getByRole('button', { name: 'Copy address' })).toBeInTheDocument();
  });

  it('offers an Arbiscan lookup of the confirmed address to both parties, worded as a lookup', () => {
    const { unmount } = renderPanel(createUsdtOrderFixture('return_received', { refundDestination: destination }), {
      isBuyer: false,
    });
    const sellerLink = screen.getByRole('link', { name: 'Look up address on Arbiscan' });
    expect(sellerLink).toHaveAttribute('href', `https://arbiscan.io/address/${REFUND_FIXTURE_ADDRESS.toLowerCase()}`);
    expect(screen.getByTestId('usdt-refund-seller')).not.toHaveTextContent(/verified/i);
    unmount();

    renderPanel(createUsdtOrderFixture('return_approved', { refundDestination: destination }));
    expect(screen.getByRole('link', { name: 'Look up address on Arbiscan' })).toHaveAttribute(
      'href',
      `https://arbiscan.io/address/${REFUND_FIXTURE_ADDRESS.toLowerCase()}`,
    );
  });

  it('shows no lookup before an address is confirmed', () => {
    renderPanel(createUsdtOrderFixture('paid'), { isBuyer: false });

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('points a seller whose payment is in manual review at the resolve panel, not at Record refund', () => {
    renderPanel(createUsdtOrderFixture('pending_payment', { refundDestination: destination }), {
      isBuyer: false,
      paymentInReview: true,
    });

    const panel = screen.getByTestId('usdt-refund-seller');
    expect(panel).toHaveTextContent(REFUND_FIXTURE_ADDRESS);
    // The transfer can still disappear, so the card asks for nothing: the review form does, under Refunded.
    expect(panel).toHaveTextContent(
      'If you verify a transfer in your wallet and need to return it, use the address the buyer confirmed.',
    );
    expect(panel).not.toHaveTextContent(/Send this refund|Record refund/);
    expect(screen.queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();
  });

  it.each([
    [
      'with',
      destination,
      'If you verify a transfer in your wallet and need to return it, use the address the buyer confirmed.',
    ],
    [
      'without',
      null,
      'If you verify a transfer in your wallet and need to return it, ask the buyer to confirm their refund address.',
    ],
  ] as const)(
    'tells the seller to send nothing while the transfer is unproven (%s an address)',
    (_case, refundDestination, copy) => {
      render(
        <MarketplaceUsdtRefundAddress
          order={createUsdtOrderFixture('cancelled', {
            paymentMethod: 'paykit',
            paymentFinality: null,
            receiptId: null,
            refundDestination,
          })}
          payment={createPaymentFixture('manual_review', { adapter: 'paykit', reviewReason: 'upstream_inconsistent' })}
          isBuyer={false}
          actOnOrder={vi.fn(async () => true)}
        />,
      );

      const panel = screen.getByTestId('usdt-refund-seller');
      expect(panel).toHaveTextContent(copy);
      expect(panel).not.toHaveTextContent(/Send this refund|record the refund/);
      expect(screen.queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();
      if (!refundDestination) return;
      expect(panel).toHaveTextContent(REFUND_FIXTURE_ADDRESS);
      expect(screen.getByRole('button', { name: 'Copy address' })).toBeInTheDocument();
    },
  );

  it.each([
    ['underpaid', 136_000_000, '136.000000 USDT'],
    ['overpaid', 138_000_000, '138.000000 USDT'],
  ])('asks the seller to return what an %s transfer carried, not the quote', (_case, received, amount) => {
    // A mismatched review closed as abandoned: the order is cancelled with the money still to return.
    renderPanel(
      createUsdtOrderFixture('cancelled', {
        paymentMethod: 'paykit',
        paymentAmountMinor: received,
        refundDestination: destination,
      }),
      { isBuyer: false },
    );
    expect(screen.getByTestId('usdt-refund-amount')).toHaveTextContent(`Refund amount: ${amount}`);
  });

  it('asks for the requested return amount instead of the whole order', () => {
    renderPanel(
      createUsdtOrderFixture('return_received', {
        refundDestination: destination,
        returnRequest: {
          state: 'received',
          reason: 'Wrong size',
          requestedAmountMinor: 5_000,
          requestedAt: '2026-08-18T09:00:00.000Z',
          updatedAt: '2026-08-19T09:00:00.000Z',
        },
      }),
      { isBuyer: false },
    );
    expect(screen.getByTestId('usdt-refund-amount')).toHaveTextContent('Refund amount: 50.000000 USDT');
  });

  it('says the seller recorded it, without claiming a check, once recorded', () => {
    renderPanel(
      createUsdtOrderFixture('refunded_external', {
        refundDestination: destination,
        externalRefund: {
          amountMinor: 13_700,
          transactionId: REFUND_FIXTURE_TX_HASH,
          recordedAt: '2026-10-10T10:00:00.000Z',
        },
      }),
      { isBuyer: false },
    );
    expect(screen.getByTestId('usdt-refund-seller')).toHaveTextContent(
      'You recorded a refund to this address. The Shop has not checked it on Arbitrum.',
    );
    expect(screen.queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();
  });

  it('keeps a retained refund address neutral after review resolves as Paid, then asks once return_received', () => {
    const paidFromReview = createUsdtOrderFixture('paid', {
      paymentMethod: 'paykit',
      refundDestination: destination,
    });
    const paidPayment = createPaymentFixture('confirmed', {
      adapter: 'paykit',
      reviewReason: 'amount_mismatch',
      resolutionOutcome: 'paid',
    });
    const { rerender } = render(
      <MarketplaceUsdtRefundAddress
        order={paidFromReview}
        payment={paidPayment}
        isBuyer={false}
        actOnOrder={vi.fn(async () => true)}
      />,
    );

    const paidPanel = screen.getByTestId('usdt-refund-seller');
    expect(paidPanel).toHaveTextContent(REFUND_FIXTURE_ADDRESS);
    expect(screen.getByRole('button', { name: 'Copy address' })).toBeInTheDocument();
    expect(paidPanel).not.toHaveTextContent(/Send this refund|Record refund/);
    expect(screen.queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();

    rerender(
      <MarketplaceUsdtRefundAddress
        order={{ ...paidFromReview, state: 'return_received' }}
        payment={paidPayment}
        isBuyer={false}
        actOnOrder={vi.fn(async () => true)}
      />,
    );

    const returnPanel = screen.getByTestId('usdt-refund-seller');
    expect(returnPanel).toHaveTextContent('Send this refund from Bitkit, then record the Arbitrum transaction hash');
    expect(screen.getByTestId('usdt-refund-amount')).toHaveTextContent('Refund amount: 137.000000 USDT');
  });

  it.each([
    ['cancel_requested', 'cancelled'],
    ['return_requested', 'return_received'],
    ['return_approved', 'return_received'],
  ] as const)('stays neutral in %s and asks the seller only once %s', (pending, due) => {
    const payment = createPaymentFixture('confirmed', { adapter: 'paykit', resolutionOutcome: 'paid' });
    const card = (state: MarketplaceOrder['state'], overrides: Partial<MarketplaceOrder> = {}) => (
      <MarketplaceUsdtRefundAddress
        order={createUsdtOrderFixture(state, {
          paymentMethod: 'paykit',
          receiptId: 'receipt-paid',
          refundDestination: destination,
          ...overrides,
        })}
        payment={payment}
        isBuyer={false}
        actOnOrder={vi.fn(async () => true)}
      />
    );
    const { rerender } = render(card(pending));
    const panel = screen.getByTestId('usdt-refund-seller');
    expect(panel).toHaveTextContent(REFUND_FIXTURE_ADDRESS);
    expect(panel).not.toHaveTextContent(/Send this refund|Record refund/);
    expect(screen.queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();

    rerender(card(due));
    expect(panel).toHaveTextContent('Send this refund from Bitkit, then record the Arbitrum transaction hash');
    expect(screen.getByTestId('usdt-refund-amount')).toHaveTextContent('Refund amount: 137.000000 USDT');

    rerender(
      card('refunded_external', {
        externalRefund: {
          amountMinor: 13_700,
          transactionId: REFUND_FIXTURE_TX_HASH,
          recordedAt: '2026-10-10T10:00:00.000Z',
        },
      }),
    );
    expect(panel).not.toHaveTextContent(/Send this refund/);
    expect(screen.queryByTestId('usdt-refund-amount')).not.toBeInTheDocument();
  });

  it('uses the unverified-transfer prompt when a disappeared abandoned review has no confirmed address yet', () => {
    renderPanel(
      createUsdtOrderFixture('cancelled', {
        paymentMethod: 'paykit',
        receiptId: null,
        refundDestination: null,
        paykitObservation: { disappeared: true },
      }),
      { isBuyer: false, reviewAbandoned: true },
    );

    const panel = screen.getByTestId('usdt-refund-seller');
    expect(panel).toHaveTextContent(
      'If you verify a transfer in your wallet and need to return it, ask the buyer to confirm their refund address.',
    );
    expect(panel).not.toHaveTextContent(/Waiting for the buyer's refund address/);
  });
});

describe('MarketplaceUsdtRefundAddress — Paykit endpoint', () => {
  it("offers the buyer's published Paykit USDT address and confirms it", async () => {
    vi.spyOn(CommerceController, 'fetchBuyerPaykitUsdtAddress').mockResolvedValue(REFUND_FIXTURE_ADDRESS);
    const { actOnOrder } = renderPanel(createUsdtOrderFixture('return_approved'));
    const user = userEvent.setup();

    const choice = await screen.findByRole('radio', { name: /Send it to my Paykit USDT address/ });
    expect(choice).toBeChecked();
    expect(screen.queryByLabelText('Arbitrum One USDT address')).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'This address accepts USDT on Arbitrum One' }));
    await user.click(screen.getByRole('button', { name: 'Confirm refund address' }));
    await waitFor(() =>
      expect(actOnOrder).toHaveBeenCalledWith(expect.anything(), 'refund.confirm_destination', {
        address: REFUND_FIXTURE_ADDRESS,
      }),
    );
  });

  it("keeps the buyer's own choice when the Paykit lookup finishes late", async () => {
    let resolveLookup: (address: string | null) => void = () => {};
    vi.spyOn(CommerceController, 'fetchBuyerPaykitUsdtAddress').mockReturnValue(
      new Promise((resolve) => {
        resolveLookup = resolve;
      }),
    );
    const { actOnOrder } = renderPanel(createUsdtOrderFixture('return_approved'));
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Arbitrum One USDT address'), REFUND_FIXTURE_OTHER_ADDRESS);
    resolveLookup(REFUND_FIXTURE_ADDRESS);

    expect(await screen.findByRole('radio', { name: /Send it to my Paykit USDT address/ })).not.toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'This address accepts USDT on Arbitrum One' }));
    await user.click(screen.getByRole('button', { name: 'Confirm refund address' }));
    await waitFor(() =>
      expect(actOnOrder).toHaveBeenCalledWith(expect.anything(), 'refund.confirm_destination', {
        address: REFUND_FIXTURE_OTHER_ADDRESS,
      }),
    );
  });

  it('keeps the selected address when the lookup finishes after the buyer ticked the network box', async () => {
    let resolveLookup: (address: string | null) => void = () => {};
    vi.spyOn(CommerceController, 'fetchBuyerPaykitUsdtAddress').mockReturnValue(
      new Promise((resolve) => {
        resolveLookup = resolve;
      }),
    );
    const order = createUsdtOrderFixture('return_approved', { paymentAddress: REFUND_FIXTURE_OTHER_ADDRESS });
    const { actOnOrder } = renderPanel(order);
    const user = userEvent.setup();

    expect(screen.getByRole('radio', { name: /Send it back to the address I paid from/ })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'This address accepts USDT on Arbitrum One' }));
    resolveLookup(REFUND_FIXTURE_ADDRESS);

    expect(await screen.findByRole('radio', { name: /Send it to my Paykit USDT address/ })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Confirm refund address' }));
    await waitFor(() =>
      expect(actOnOrder).toHaveBeenCalledWith(expect.anything(), 'refund.confirm_destination', {
        address: REFUND_FIXTURE_OTHER_ADDRESS,
      }),
    );
  });

  it.each([
    ['another', [/Send it to another Arbitrum One USDT address/]],
    [
      'the paid-from address again',
      [/Send it to another Arbitrum One USDT address/, /Send it back to the address I paid from/],
    ],
  ])('keeps %s when the buyer picked it before the lookup finished', async (_, picks) => {
    let resolveLookup: (address: string | null) => void = () => {};
    vi.spyOn(CommerceController, 'fetchBuyerPaykitUsdtAddress').mockReturnValue(
      new Promise((resolve) => {
        resolveLookup = resolve;
      }),
    );
    renderPanel(createUsdtOrderFixture('return_approved', { paymentAddress: REFUND_FIXTURE_OTHER_ADDRESS }));
    const user = userEvent.setup();

    for (const name of picks) await user.click(screen.getByRole('radio', { name }));
    resolveLookup(REFUND_FIXTURE_ADDRESS);

    expect(await screen.findByRole('radio', { name: /Send it to my Paykit USDT address/ })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: picks[picks.length - 1] })).toBeChecked();
  });

  it('logs a failed lookup instead of leaving it unhandled', async () => {
    vi.spyOn(CommerceController, 'fetchBuyerPaykitUsdtAddress').mockRejectedValue(new Error('bad pubky'));
    renderPanel(createUsdtOrderFixture('return_approved'));

    expect(await screen.findByLabelText('Arbitrum One USDT address')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Send it to my Paykit USDT address/ })).toBeNull();
  });
});
