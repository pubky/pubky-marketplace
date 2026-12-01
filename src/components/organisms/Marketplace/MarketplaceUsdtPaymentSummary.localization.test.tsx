import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { createUsdtOrderFixture } from '@/test/fixtures/commerce/usdt-orders';
import { MarketplaceUsdtPaymentSummary } from './MarketplaceUsdtPaymentSummary';

vi.unmock('next-intl');

describe('USDT payment summary localization', () => {
  it.each(['pt-BR', 'pt-PT', 'es', 'tr', 'id'])(
    'renders the seller settlement status and receipt in %s',
    async (locale) => {
      const { default: messages } = await import(`../../../../messages/${locale}.json`);
      const { order, payment } = createUsdtOrderFixture('received');
      render(
        <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
          <MarketplaceUsdtPaymentSummary order={order} payment={payment} isBuyer={false} />
        </NextIntlClientProvider>,
      );

      expect(screen.getByTestId('usdt-phase-copy')).toHaveTextContent(messages.PaymentDetails.seller_received);
      const receipt = screen.getByTestId('usdt-paid-as');
      expect(receipt).not.toHaveTextContent('paid as');
      const settledAmount = new Intl.NumberFormat(locale, { minimumFractionDigits: 6 }).format(
        order.paymentAmountMinor! / 1_000_000,
      );
      expect(receipt).toHaveTextContent(`${settledAmount} USDT`);
    },
  );
});
