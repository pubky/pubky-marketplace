import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as commerceConfig from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { ValidationErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { toast } from '@/molecules/Toaster/toast';
import { createOrderFixture } from '@/test/fixtures/commerce/orders';
import { MarketplacePickupRevealDialog } from './MarketplacePickupRevealDialog';
import { MarketplaceShippingLabelDialog } from './MarketplaceShippingLabelDialog';

vi.unmock('next-intl');
vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));

beforeEach(() => {
  vi.spyOn(commerceConfig, 'getCommerceAdapterMode').mockReturnValue('transaction-service');
});

describe.each(['pt-BR', 'pt-PT', 'es', 'tr', 'id'])('fulfillment dialogs in %s', (locale) => {
  it('shows the buyer why the meeting point is hidden', async () => {
    const { default: messages } = await import(`../../../../messages/${locale}.json`);
    const user = userEvent.setup();
    vi.spyOn(CommerceController, 'fetchPickupReveal').mockRejectedValue(
      Err.validation(ValidationErrorCode.INVALID_INPUT, 'Pickup unavailable', {
        service: ErrorService.Marketplace,
        operation: 'fetchPickupReveal',
        context: { refusal: 'payment_unconfirmed' },
      }),
    );
    render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <MarketplacePickupRevealDialog order={createOrderFixture('pending_payment')} />
      </NextIntlClientProvider>,
    );
    await user.click(screen.getByRole('button', { name: messages.MarketplacePickupRevealDialog.meetingPoint }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      messages.MarketplacePickupRevealDialog.paymentUnconfirmed,
    );
  });

  it('labels the parcel dimensions and explains missing Shippo credentials to the seller', async () => {
    const { default: messages } = await import(`../../../../messages/${locale}.json`);
    const parcelText = createTranslator({ locale, messages, namespace: 'MarketplaceListingForm' });
    const user = userEvent.setup();
    vi.spyOn(CommerceController, 'getShippingLabel').mockResolvedValue(null);
    vi.spyOn(CommerceController, 'quoteShippingRates').mockRejectedValue(
      Err.validation(ValidationErrorCode.INVALID_INPUT, 'No credentials', {
        service: ErrorService.Local,
        operation: 'quoteRates',
        context: { reason: 'shippo_setup_required' },
      }),
    );
    render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <MarketplaceShippingLabelDialog order={createOrderFixture('paid')} actOnOrder={vi.fn()} />
      </NextIntlClientProvider>,
    );
    await user.click(screen.getByRole('button', { name: messages.MarketplaceShippingLabelDialog.shippingLabel }));
    for (const [key, unit] of [
      ['weightValue1', 'g'],
      ['lengthValue1', 'mm'],
      ['widthValue1', 'mm'],
      ['heightValue1', 'mm'],
    ]) {
      fireEvent.change(await screen.findByLabelText(parcelText(key, { value1: unit })), { target: { value: '10' } });
    }
    await user.click(screen.getByRole('button', { name: messages.MarketplaceShippingLabelDialog.getRates }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        title: messages.MarketplaceShippingLabelDialog.couldNotQuoteRates,
        description: messages.CheckoutFailures.shippoSetupRequired,
      }),
    );
  });
});
