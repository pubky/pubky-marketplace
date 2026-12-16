import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { createOrderFixture } from '@/test/fixtures/commerce/orders';
import { MarketplaceOrderActions } from './MarketplaceOrderActions';

vi.unmock('next-intl');

const actions = [
  { state: 'pending_payment', isBuyer: true, button: 'cancelCheckout', title: 'cancelCheckout' },
  { state: 'paid', isBuyer: true, button: 'cancelOrder', title: 'cancelOrder' },
  { state: 'processing', isBuyer: false, button: 'markShipped', title: 'shipDialogTitle' },
  { state: 'delivered', isBuyer: true, button: 'requestReturn', title: 'returnDialogTitle' },
  { state: 'completed', isBuyer: true, button: 'leaveReview', title: 'reviewDialogTitle' },
  { state: 'completed', isBuyer: true, button: 'editReview', title: 'editReviewDialogTitle' },
] as const;

beforeEach(() => {
  vi.spyOn(CommerceController, 'getMarketplaceBandConsent').mockResolvedValue(null);
  vi.spyOn(CommerceController, 'getManualReviewRemovals').mockResolvedValue([]);
  vi.spyOn(CommerceController, 'getOwnMarketplaceOrderReviews').mockResolvedValue([]);
  vi.spyOn(CommerceController, 'getAwaitingReleaseOwnMarketplaceReviews').mockResolvedValue([]);
});

describe.each(['pt-BR', 'pt-PT', 'es', 'tr', 'id'])('order action dialogs in %s', (locale) => {
  it.each(actions)('opens $button with a localized accessible name', async ({ state, isBuyer, button, title }) => {
    const { default: messages } = await import(`../../../../messages/${locale}.json`);
    const user = userEvent.setup();
    const labels = messages.MarketplaceOrderActions;
    const order = createOrderFixture(state);
    if (button === 'editReview') {
      order.reviews = [
        {
          id: '018f47d2-6a27-7c23-a62f-000000000601',
          reviewerPubky: order.buyerPubky,
          subjectPubky: order.sellerPubky,
          createdAt: new Date().toISOString(),
          rating: 5,
          text: 'The boots fit comfortably.',
        },
      ];
    }
    render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <MarketplaceOrderActions order={order} isBuyer={isBuyer} canEditReview actOnOrder={vi.fn()} />
      </NextIntlClientProvider>,
    );

    await user.click(screen.getByRole('button', { name: labels[button] }));
    const dialog = screen.getByRole('dialog');
    expect(labels[title]).toBeTypeOf('string');
    expect(dialog).toHaveAccessibleName(labels[title]);
    const confirm = within(dialog).getByRole('button', { name: labels.confirm });
    if (button === 'markShipped') {
      await user.click(confirm);
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(messages.Validation.selectCarrier);
    }
    if (button === 'requestReturn') {
      const amount = within(dialog).getByDisplayValue('137,00');
      await user.clear(amount);
      await user.type(amount, '12,345');
      expect(await within(dialog).findByText(messages.Validation.returnAmountInvalid)).toBeVisible();
      await user.clear(amount);
      await user.type(amount, '138,00');
      expect(await within(dialog).findByText(messages.Validation.returnAmountCap)).toBeVisible();
    }
    if (button === 'leaveReview') {
      const translate = createTranslator({ locale, messages });
      const itemRating = within(dialog).getByRole('radiogroup', {
        name: translate('MarketplaceReviewFields.ratingForTitle', { title: order.lines[0].title }),
      });
      for (const count of [1, 2]) {
        const name = translate('MarketplaceStarRating.stars', { count });
        expect(within(itemRating).getByRole('radio', { name })).toHaveAttribute('value', String(count));
      }
      expect(within(dialog).getByTestId('review-disclosure')).toHaveTextContent(labels.buyerReviewWithPriceRanges);
    }
    if (button === 'editReview') {
      expect(within(dialog).getByDisplayValue('The boots fit comfortably.')).toBeInTheDocument();
    }
  });
});
