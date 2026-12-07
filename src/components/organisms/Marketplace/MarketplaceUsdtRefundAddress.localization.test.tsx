import { fireEvent, render, screen } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { formatOrderInstant } from '@/libs/commerce/checkout-hold';
import { createUsdtOrderFixture } from '@/test/fixtures/commerce/orders';
import { REFUND_FIXTURE_ADDRESS } from '@/test/fixtures/commerce/usdt-refund.wire';
import { MarketplaceOrderActions } from './MarketplaceOrderActions';
import { MarketplaceUsdtRefundAddress } from './MarketplaceUsdtRefundAddress';

vi.unmock('next-intl');

it.each(['pt-BR', 'pt-PT', 'es', 'tr', 'id'])(
  'shows refund instructions, validation, amount and date in %s',
  async (locale) => {
    const { default: messages } = await import(`../../../../messages/${locale}.json`);
    const text = createTranslator({ locale, messages, namespace: 'MarketplaceUsdtRefundAddress' });
    vi.spyOn(CommerceController, 'fetchBuyerPaykitUsdtAddress').mockResolvedValue(null);
    const actOnOrder = vi.fn();
    const view = render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <MarketplaceUsdtRefundAddress
          order={createUsdtOrderFixture('return_approved')}
          payment={null}
          isBuyer
          actOnOrder={actOnOrder}
        />
      </NextIntlClientProvider>,
    );
    expect(screen.getByTestId('usdt-refund-buyer')).toHaveTextContent(text('buyerNeededDue'));
    fireEvent.click(screen.getByRole('button', { name: text('confirmRefundAddress') }));
    expect(await screen.findByText(messages.Validation.usdtAddressRequired)).toBeInTheDocument();
    expect(screen.getByText(messages.Validation.usdtNetworkConfirmationRequired)).toBeInTheDocument();
    expect(actOnOrder).not.toHaveBeenCalled();

    const confirmedAt = '2026-10-09T16:00:00.000Z';
    const order = createUsdtOrderFixture('return_approved', {
      refundDestination: {
        address: REFUND_FIXTURE_ADDRESS,
        network: 'arbitrum-one',
        asset: 'USDT',
        source: 'buyer_entered',
        confirmedAt,
      },
    });
    view.rerender(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <MarketplaceUsdtRefundAddress order={order} payment={null} isBuyer={false} actOnOrder={actOnOrder} />
      </NextIntlClientProvider>,
    );

    expect(screen.getByTestId('usdt-refund-seller')).toHaveTextContent(text('sellerConfirmed'));
    expect(screen.getByTestId('usdt-refund-destination')).toHaveTextContent(
      text('networkConfirmedAt', { confirmed: formatOrderInstant(confirmedAt, locale)! }),
    );
    const amount = new Intl.NumberFormat(locale, { minimumFractionDigits: 6 }).format(137) + ' USDT';
    expect(screen.getByTestId('usdt-refund-amount')).toHaveTextContent(text('refundAmountValue', { amount }));

    view.rerender(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <MarketplaceOrderActions
          order={{ ...order, state: 'return_received' }}
          isBuyer={false}
          canEditReview={false}
          actOnOrder={actOnOrder}
        />
      </NextIntlClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: messages.MarketplaceOrderActions.recordRefund }));
    expect(
      await screen.findByRole('dialog', { name: messages.MarketplaceOrderActions.recordRefund }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(text('referenceLabel'))).toBeInTheDocument();
  },
);
