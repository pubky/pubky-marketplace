// Intentional import order — browser-mode mock factories rely on stable aliases.
/* eslint-disable simple-import-sort/imports */
import { describe, expect, it, vi } from 'vitest';
import { renderForVRT, VRT_ROOT_TESTID } from '@/test-utils/vrt';
import { VRT_VIEWPORT_DESKTOP, VRT_VIEWPORT_MOBILE } from '@/test-utils/vrt.viewports';
import { MarketplaceOrderActions } from '@/organisms/Marketplace/MarketplaceOrderActions';

// The post-purchase action dialogs: return request, review, shipment
// tracking, and external-refund evidence. These are the forms the buyer and
// seller journeys submit, so each one needs a rendered baseline of its open
// state — the order timelines only baseline the resulting card states.
const fixtures = vi.hoisted(async () => {
  const { createOrderFixture, createUsdtOrderFixture, ORDER_FIXTURE_BUYER, ORDER_FIXTURE_SELLER } =
    await import('@/test/fixtures/commerce/orders');
  const { REFUND_FIXTURE_ADDRESS } = await import('@/test/fixtures/commerce/usdt-refund.wire');
  const { VRT_FROZEN_NOW_MS, HOUR_MS } = await import('@/test-utils/vrt.clock');
  const listings = [
    { id: 'boots', title: 'Handmade leather boots' },
    { id: 'belt', title: 'Braided leather belt' },
    { id: 'wallet', title: 'Slim leather wallet' },
  ];
  const threeItemLines = listings.map(({ id, title }) => ({
    ...createOrderFixture('completed').lines[0],
    listingAggregateId: `listing:${ORDER_FIXTURE_SELLER}_${id}`,
    title,
  }));
  return {
    threeItemOrder: createOrderFixture('completed', { lines: threeItemLines, reviews: [] }),
    threeItemReviewedOrder: createOrderFixture('completed', {
      lines: threeItemLines,
      reviews: listings.slice(0, 2).map(({ id }, index) => ({
        id: `018f47d2-6a27-7c23-a62f-00000000070${index}`,
        reviewerPubky: ORDER_FIXTURE_BUYER,
        subjectPubky: ORDER_FIXTURE_SELLER,
        listingAggregateId: `listing:${ORDER_FIXTURE_SELLER}_${id}`,
        rating: index === 0 ? 5 : 3,
        text: index === 0 ? 'Sturdy and comfortable.' : '',
        shipping: 4,
        communication: 5,
        createdAt: new Date(VRT_FROZEN_NOW_MS - HOUR_MS).toISOString(),
      })),
    }),
    usdtRefundOrder: createUsdtOrderFixture('return_received', {
      refundDestination: {
        address: REFUND_FIXTURE_ADDRESS,
        network: 'arbitrum-one',
        asset: 'USDT',
        source: 'buyer_entered',
        confirmedAt: '2026-10-09T16:00:00.000Z',
      },
    }),
    usdtRefundWaitingOrder: createUsdtOrderFixture('return_received'),
    deliveredOrder: createOrderFixture('delivered'),
    paidOrder: createOrderFixture('paid'),
    pickupOrder: createOrderFixture('paid', { fulfillment: 'pickup' }),
    pendingShippingOrder: createOrderFixture('pending_payment', { fulfillment: 'shipping' }),
    returnReceivedOrder: createOrderFixture('return_received'),
    bitcoinRefundOrder: createOrderFixture('return_received', {
      paymentMethod: 'bitcoin',
      paykitTotalSats: 1_255,
      merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
      bitcoinPayable: { amountMinor: 1_255, currency: 'SAT', exponent: 0 },
      subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
      shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
      total: { amountMinor: 1_255, currency: 'BTC', exponent: 8 },
    }),
  };
});

// The review scenes use the order's published reviews and have no pending local changes.
vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getMarketplaceBandConsent: async () => null,
    getOwnMarketplaceOrderReviews: async () => [],
    getAwaitingReleaseOwnMarketplaceReviews: async () => [],
    getManualReviewRemovals: async () => [],
  },
}));

async function openDialog(trigger: { click: () => Promise<void> }) {
  await trigger.click();
  await vi.waitFor(() => {
    if (!document.querySelector('[role="dialog"]')) throw new Error('Dialog has not opened yet.');
  });
}

function ActionsHarness({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto flex w-full max-w-xl flex-col gap-6 px-6 py-10">{children}</main>;
}

describe('Marketplace order action dialogs — visual regression', () => {
  it('renders the open return request dialog at desktop viewport', async () => {
    const { deliveredOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions order={deliveredOrder} isBuyer canEditReview={false} actOnOrder={async () => false} />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Request return' }));
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-return-open-desktop');
  });

  it('renders the open return request dialog at mobile viewport', async () => {
    const { deliveredOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions order={deliveredOrder} isBuyer canEditReview={false} actOnOrder={async () => false} />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_MOBILE },
    );
    await openDialog(screen.getByRole('button', { name: 'Request return' }));
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-return-open-mobile');
  });

  it('renders the open review form at desktop viewport', async () => {
    const { deliveredOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions order={deliveredOrder} isBuyer canEditReview={false} actOnOrder={async () => false} />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Leave review' }));
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-review-open-desktop');
  });

  it('renders the per-item review form of a three-item order at desktop viewport', async () => {
    const { threeItemOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions order={threeItemOrder} isBuyer canEditReview actOnOrder={async () => false} />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Leave review' }));
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-review-items-desktop');
  });

  it('renders the per-item review form of a three-item order at mobile viewport', async () => {
    const { threeItemOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions order={threeItemOrder} isBuyer canEditReview actOnOrder={async () => false} />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_MOBILE },
    );
    await openDialog(screen.getByRole('button', { name: 'Leave review' }));
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-review-items-mobile');
  });

  it('renders the edit form of reviewed items with the seller ratings at desktop viewport', async () => {
    const { threeItemReviewedOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions order={threeItemReviewedOrder} isBuyer canEditReview actOnOrder={async () => false} />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Edit review' }));
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-review-edit-items-desktop');
  });

  it('renders the review-more-items form with the seller ratings kept at desktop viewport', async () => {
    const { threeItemReviewedOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions order={threeItemReviewedOrder} isBuyer canEditReview actOnOrder={async () => false} />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Review more items' }));
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-review-more-items-desktop');
  });

  it('renders the open shipment tracking dialog at desktop viewport', async () => {
    const { paidOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions
          order={paidOrder}
          isBuyer={false}
          canEditReview={false}
          actOnOrder={async () => false}
        />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Mark shipped' }));
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-ship-open-desktop');
  });

  it('renders the open external refund evidence dialog at desktop viewport', async () => {
    const { returnReceivedOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions
          order={returnReceivedOrder}
          isBuyer={false}
          canEditReview={false}
          actOnOrder={async () => false}
        />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Record refund' }));
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-refund-open-desktop');
  });

  it('renders the open Bitcoin refund dialog with the payment-code equation', async () => {
    const { bitcoinRefundOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions
          order={bitcoinRefundOrder}
          isBuyer={false}
          canEditReview={false}
          actOnOrder={async () => false}
        />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Record refund' }));
    await expect.element(screen.getByLabelText('Amount (₿)')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-refund-bitcoin-desktop');
  });

  it('renders the open USDT refund dialog with the buyer address and Arbitrum hash field', async () => {
    const { usdtRefundOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions
          order={usdtRefundOrder}
          isBuyer={false}
          canEditReview={false}
          actOnOrder={async () => false}
        />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Record refund' }));
    await expect.element(screen.getByLabelText('Arbitrum transaction hash')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('dialog-order-refund-usdt-desktop');
  });

  it('renders Record refund held until the buyer confirms a USDT refund address', async () => {
    const { usdtRefundWaitingOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions
          order={usdtRefundWaitingOrder}
          isBuyer={false}
          canEditReview={false}
          actOnOrder={async () => false}
        />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await expect.element(screen.getByTestId('usdt-refund-address-hint')).toBeVisible();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('order-actions-refund-usdt-held-desktop');
  });

  it('renders the open pickup cancellation dialog', async () => {
    const { pickupOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions order={pickupOrder} isBuyer canEditReview={false} actOnOrder={async () => false} />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Cancel order' }));
    await expect(screen.getByTestId('dialog-content')).toMatchScreenshot('dialog-order-cancel-pickup-open-desktop');
  });

  it('renders the open shipping cancellation-request dialog', async () => {
    const { pendingShippingOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions
          order={pendingShippingOrder}
          isBuyer
          canEditReview={false}
          actOnOrder={async () => false}
        />
      </ActionsHarness>,
      { viewport: VRT_VIEWPORT_DESKTOP },
    );
    await openDialog(screen.getByRole('button', { name: 'Cancel checkout' }));
    await expect(screen.getByTestId('dialog-content')).toMatchScreenshot('dialog-order-cancel-shipping-open-desktop');
  });

  it.each([
    { layout: 'desktop', viewport: { width: 1280, height: 900 } },
    { layout: 'mobile', viewport: { width: 375, height: 812 } },
  ])('renders the unpaid shipping cancellation dialog in the $layout viewport', async ({ layout, viewport }) => {
    const { pendingShippingOrder } = await fixtures;

    const screen = await renderForVRT(
      <ActionsHarness>
        <MarketplaceOrderActions
          order={pendingShippingOrder}
          isBuyer
          canEditReview={false}
          actOnOrder={async () => false}
        />
      </ActionsHarness>,
      { viewport },
    );
    await openDialog(screen.getByRole('button', { name: 'Cancel checkout' }));
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      `dialog-order-cancel-shipping-open-${layout}-viewport`,
    );
  });
});
