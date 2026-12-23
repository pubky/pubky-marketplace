import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PAYMENT_WINDOW_ELAPSED_REASON } from '@/libs/commerce/checkout-hold';
import { createOrderFixture, createPaymentFixture } from '@/test/fixtures/commerce/orders';
import { MarketplacePaymentStatusBadge } from './MarketplacePaymentStatusBadge';

describe('MarketplacePaymentStatusBadge', () => {
  it('names a buyer-cancelled checkout as cancelled, not an expired window (#359)', () => {
    const order = createOrderFixture('cancelled', { cancellationReason: 'Changed my mind' });
    render(<MarketplacePaymentStatusBadge order={order} payment={createPaymentFixture('expired')} />);

    expect(screen.getByText('Order cancelled')).toBeInTheDocument();
    expect(screen.queryByText('Payment window expired')).not.toBeInTheDocument();
  });

  it.each([
    ['lapsed at Pay by', PAYMENT_WINDOW_ELAPSED_REASON],
    ['the service cancelled as an idle checkout', 'checkout idle elapsed'],
    ['carries no reason', null],
    ['omits the reason', undefined],
  ])('keeps the expired window for an order that %s', (_label, cancellationReason) => {
    const order = createOrderFixture('cancelled', { cancellationReason });
    render(<MarketplacePaymentStatusBadge order={order} payment={createPaymentFixture('expired')} />);

    expect(screen.getByText('Payment window expired')).toBeInTheDocument();
  });

  it.each([
    ['Bitcoin', { paymentMethod: 'paykit', paymentAsset: 'BTC' }],
    ['USDT', { paymentMethod: 'paykit', paymentAsset: 'USDT', paymentFinality: 'final' }],
    ['Paykit without a known asset', { paymentMethod: 'paykit', paymentAsset: null }],
  ] as const)('says that a %s review was refunded, without the check of a paid order', (_rail, fields) => {
    const payment = createPaymentFixture('confirmed', { adapter: 'paykit', resolutionOutcome: 'refunded' });
    const { container } = render(
      <MarketplacePaymentStatusBadge order={createOrderFixture('refunded_external', fields)} payment={payment} />,
    );

    expect(container).toHaveTextContent(/^Refunded$/);
    expect(container.querySelector('svg')).toBeNull();
  });
});
