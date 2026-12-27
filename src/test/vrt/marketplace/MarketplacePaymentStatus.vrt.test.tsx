// Intentional import order — browser-mode mock factories rely on stable aliases.
/* eslint-disable simple-import-sort/imports */
import { createMarketplaceVrtAuthStore, createMarketplaceVrtCommerceController } from '@/test/mocks/marketplace-vrt';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectVrtSurface, renderForVRT, VRT_ROOT_TESTID } from '@/test-utils/vrt';
import { VRT_VIEWPORT_DESKTOP, VRT_VIEWPORT_MOBILE } from '@/test-utils/vrt.viewports';
import { HOUR_MS, MINUTE_MS, VRT_FROZEN_NOW_MS } from '@/test-utils/vrt.clock';
import projectionSamples from '@/libs/commerce/contracts/samples/projections.json';
import { marketplaceOrderSchema } from '@/core/services/marketplace/marketplace-projections';
import { toCamelCaseWire } from '@/libs/commerce/wire-casing';
import { setupFixedDateLocale } from '@/test-utils/date-locale';
import { MarketplacePaymentStatusCard } from '@/organisms/Marketplace/MarketplacePaymentStatusCard';
import { USDT_ORDER_FIELDS } from '@/test/fixtures/commerce/usdt-orders';
import { USDT_RESOLVE_TX_HASH } from '@/test/fixtures/commerce/usdt-payment-review.wire';
import { REFUND_FIXTURE_ADDRESS } from '@/test/fixtures/commerce/usdt-refund.wire';
import { userEvent } from 'vitest/browser';

setupFixedDateLocale('en-US');

/**
 * Every buyer-visible payment state of the truthful status card (plan task
 * 4.6), rendered for baselines (task 4.8):
 *
 * - `locks-paykit` mode: awaiting (start / registered),
 *   confirmed with the digital delivery view (locked and unlocked), expired,
 *   and manual review. Detection and confirmation counts are deliberately
 *   absent from every one of these — the upstream contract keeps them
 *   internal.
 * - sandbox mode: the simulate affordances and the finer-grained simulated
 *   `detected` state, which may exist ONLY under the visible sandbox label —
 *   the label is part of these baselines on purpose.
 */

const fixtures = vi.hoisted(async () => {
  const { createOrderFixture, createPaymentFixture, ORDER_FIXTURE_BUYER } =
    await import('@/test/fixtures/commerce/orders');
  return { createOrderFixture, createPaymentFixture, buyer: ORDER_FIXTURE_BUYER };
});

const view = vi.hoisted(() => ({
  deployEnv: 'production' as 'production' | 'staging' | undefined,
  paykitServerApi: 'fork' as 'fork' | 'upstream',
  currentUserPubky: 's'.repeat(52) as string | null,
  locks: {
    enabled: true,
    correlation: null as unknown,
    isStarting: false,
    isUnlocking: false,
    delivery: null as unknown,
    error: null as string | null,
    admission: null as unknown,
  },
  sellerConfig: {
    bitcoinAvailable: true,
    bitcoinOfferAvailable: true,
    paypalAvailable: true,
  } as Record<string, boolean>,
  usdtAvailable: false,
}));

vi.mock('@/hooks/useMarketplaceLocksPayment/useMarketplaceLocksPayment', () => ({
  useMarketplaceLocksPayment: () => ({
    ...view.locks,
    start: vi.fn(async () => false),
    unlock: vi.fn(async () => false),
    resumePolling: vi.fn(),
  }),
}));

// Staging amber is gated on the deploy environment. Each scene names its
// environment: locks-paykit and the production method-picker run on
// production (no amber money notice; awaiting payment shows muted hold
// copy). Other transaction-service scenes run on staging (test rails —
// no real funds move). Sandbox scenes render no notice.
vi.mock('@/libs/runtime-config/runtime-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/libs/runtime-config/runtime-config')>();
  return {
    ...actual,
    getDeployEnv: () => view.deployEnv,
    getLocksUrl: () => 'https://locks.example.com',
    getPaykitServerApi: () => view.paykitServerApi,
  };
});

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: createMarketplaceVrtAuthStore({
    getCurrentUserPubky: () => view.currentUserPubky,
  }),
}));

vi.mock('@/controllers/commerce/commerce', async () => {
  const { ORDER_FIXTURE_SELLER } = await import('@/test/fixtures/commerce/orders');
  return {
    CommerceController: {
      ...createMarketplaceVrtCommerceController(),
      getOrFetchListingIfFound: vi.fn(async () => ({
        digitalLock: {
          policyUri: `pubky://${ORDER_FIXTURE_SELLER}/pub/locks.app/${'0'.repeat(52)}.json`,
          criterionId: 'criterion-1',
          contentPath: 'field_recordings/archive.zip',
          resourceHash: 'a'.repeat(64),
          minimumConfirmations: 1,
        },
      })),
      getSellerPaymentConfig: vi.fn(async () => view.sellerConfig),
      getDeliveryAddresses: vi.fn(async () => []),
      fetchUsdtPaymentsAvailable: vi.fn(async () => view.usdtAvailable),
      bindPaymentMethod: vi.fn(async () => ({})),
      markFiatPaid: vi.fn(async () => ({})),
      confirmFiatReceived: vi.fn(async () => ({})),
      executeMarketplaceCommand: vi.fn(async () => ({ ok: true })),
    },
  };
});

function makeCorrelation(registered: boolean) {
  return {
    id: 'fixture-correlation',
    owner_id: 'b'.repeat(52),
    payment_id: '018f47d2-6a27-7c23-a49d-000000000301',
    order_id: '018f47d2-6a27-7c23-a49d-000000000001',
    seller_pubky: 's'.repeat(52),
    bundle_id: '000G40R40M30E209185GR38E1W',
    policy_uri: `pubky://${'s'.repeat(52)}/pub/locks.app/${'0'.repeat(52)}.json`,
    criterion_id: 'criterion-1',
    content_path: 'field_recordings/archive.zip',
    resource_hash: 'a'.repeat(64),
    window_expires_at: '2026-08-20T21:00:00.000Z',
    registered,
    created_at: 1,
    updated_at: 1,
  };
}

const HOLD_DEADLINE = '2026-08-20T21:15:00.000Z';
// The Paykit window before the hold (its deadline plus the 60 s margin).
const ORDER_CREATED_AT = '2026-08-20T20:46:00.000Z';
const ACTIVATED_REQUEST_DEADLINE = '2026-08-20T21:07:00.000Z';

function Harness({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto flex w-full max-w-xl flex-col gap-6 px-6 py-10">{children}</main>;
}

async function renderCard(
  paymentState: 'awaiting_entitlement' | 'detected' | 'confirmed' | 'expired' | 'manual_review',
  adapterMode: 'sandbox' | 'transaction-service' | 'locks-paykit',
  options: {
    adapter?: 'sandbox' | 'locks' | 'paykit' | 'paypal';
    orderState?: 'pending_payment' | 'paid' | 'cancelled';
    orderOverrides?: Record<string, unknown>;
    paymentOverrides?: Record<string, unknown>;
    isBuyer?: boolean;
    viewport?: object;
    deployEnv?: 'production' | 'staging';
    paykitServerApi?: 'fork' | 'upstream';
    currentUserPubky?: string | null;
  } = {},
) {
  const { createOrderFixture, createPaymentFixture } = await fixtures;
  view.deployEnv = options.deployEnv ?? 'production';
  view.paykitServerApi = options.paykitServerApi ?? 'fork';
  view.currentUserPubky = options.currentUserPubky ?? 's'.repeat(52);
  const payment = createPaymentFixture(paymentState, {
    adapter: options.adapter ?? 'sandbox',
    locksBundleId: undefined,
    ...(options.paymentOverrides ?? {}),
  });
  const order = createOrderFixture(options.orderState ?? (paymentState === 'confirmed' ? 'paid' : 'pending_payment'), {
    paymentId: payment.id,
    ...(options.orderOverrides ?? {}),
  });
  return await renderForVRT(
    <Harness>
      <MarketplacePaymentStatusCard
        order={order}
        payment={payment}
        isBuyer={options.isBuyer ?? true}
        adapterMode={adapterMode}
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />
    </Harness>,
    { viewport: (options.viewport as never) ?? VRT_VIEWPORT_DESKTOP },
  );
}

describe('Marketplace payment status card — visual regression', () => {
  afterEach(() => {
    view.locks = { ...view.locks, admission: null };
  });

  for (const [name, viewport] of [
    ['desktop', VRT_VIEWPORT_DESKTOP],
    ['mobile', VRT_VIEWPORT_MOBILE],
  ] as const) {
    it(`keeps the contact hint visible while waiting on ${name}`, async () => {
      const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
        viewport,
        orderOverrides: {
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
          paykitDeliveryState: 'pending',
          holdExpiresAt: HOLD_DEADLINE,
        },
      });
      await expect
        .element(screen.getByRole('button', { name: 'Need help?' }))
        .toHaveAttribute('aria-expanded', 'false');
      await expect.element(screen.getByTestId('paykit-seller-contact')).toBeVisible();
      await expect.element(screen.getByTestId('paykit-handshake-qr')).toBeVisible();
      await expect.element(screen.getByTestId('paykit-delivery-status')).toHaveTextContent('Waiting for Bitkit.');
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(`payment-status-waiting-contact-${name}`);
    });

    it(`asks the buyer to check Bitkit, never claiming non-delivery, when the request reads failed on ${name}`, async () => {
      const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
        viewport,
        orderOverrides: {
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
          paykitDeliveryState: 'failed',
          holdExpiresAt: HOLD_DEADLINE,
        },
      });
      await expect
        .element(screen.getByTestId('paykit-delivery-failed'))
        .toHaveTextContent("We couldn't confirm the payment request reached Bitkit.");
      await expect.element(screen.getByTestId('paykit-seller-contact')).toBeVisible();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
        `payment-status-delivery-unconfirmed-${name}`,
      );
    });

    it(`keeps request help below the payment card on ${name}`, async () => {
      const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
        viewport,
        orderOverrides: {
          paymentMethod: 'bitcoin',
          paykitRequestState: 'pending',
          paykitDeliveryState: 'delivered',
          holdExpiresAt: HOLD_DEADLINE,
        },
      });
      const help = screen.getByRole('button', { name: 'Need help?' });
      await expect.element(help).toHaveAttribute('aria-expanded', 'false');
      await help.click();
      await expect.element(screen.getByText(/After you pay/)).toBeVisible();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(`payment-status-bitkit-help-${name}`);
    });
  }

  it('renders awaiting entitlement with the wallet payment request action (locks-paykit) at desktop viewport', async () => {
    view.locks = { ...view.locks, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'locks-paykit', {
      adapter: 'sandbox',
      paykitServerApi: 'upstream',
    });
    await expect.element(screen.getByRole('button', { name: /Request payment in your wallet/ })).toBeVisible();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-awaiting-start-desktop');
  });

  it('renders awaiting entitlement with the wallet payment request action at mobile viewport', async () => {
    view.locks = { ...view.locks, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'locks-paykit', {
      adapter: 'sandbox',
      paykitServerApi: 'upstream',
      viewport: VRT_VIEWPORT_MOBILE,
    });
    await expect.element(screen.getByRole('button', { name: /Request payment in your wallet/ })).toBeVisible();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-awaiting-start-mobile');
  });

  it('renders a registered payment request awaiting server-side verification at desktop viewport', async () => {
    view.locks = {
      ...view.locks,
      correlation: makeCorrelation(true),
      delivery: null,
      error: null,
    };
    const screen = await renderCard('awaiting_entitlement', 'locks-paykit', { adapter: 'locks' });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-awaiting-registered-desktop');
  });

  it('renders Reader wallet setup needed while the Lock Server admits the request at desktop viewport', async () => {
    view.locks = {
      ...view.locks,
      correlation: makeCorrelation(true),
      delivery: null,
      error: null,
      admission: { kind: 'in_flight', readerWalletSetupNeeded: true },
    };
    const screen = await renderCard('awaiting_entitlement', 'locks-paykit', { adapter: 'locks' });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-locks-wallet-setup-desktop');
  });

  it('renders a terminal invoice admission failure (reader not payable) at desktop viewport', async () => {
    view.locks = {
      ...view.locks,
      correlation: makeCorrelation(true),
      delivery: null,
      error: null,
      admission: { kind: 'failed', failure: 'reader_not_payable' },
    };
    const screen = await renderCard('awaiting_entitlement', 'locks-paykit', { adapter: 'locks' });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-locks-not-payable-desktop');
  });

  it('renders a confirmed payment with the locked digital delivery at desktop viewport', async () => {
    view.locks = {
      ...view.locks,
      correlation: makeCorrelation(true),
      delivery: null,
      error: null,
    };
    const screen = await renderCard('confirmed', 'locks-paykit', { adapter: 'locks' });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-confirmed-locked-desktop');
  });

  it('renders the unlocked digital delivery with its verified file at desktop viewport', async () => {
    view.locks = {
      ...view.locks,
      correlation: makeCorrelation(true),
      delivery: { objectUrl: 'blob:vrt-fixture', fileName: 'archive.zip', byteSize: 48_213 },
      error: null,
    };
    const screen = await renderCard('confirmed', 'locks-paykit', { adapter: 'locks' });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-delivery-unlocked-desktop');
  });

  it('renders the marketplace-expired state at desktop viewport', async () => {
    view.locks = {
      ...view.locks,
      correlation: makeCorrelation(true),
      delivery: null,
      error: null,
    };
    const screen = await renderCard('expired', 'locks-paykit', { adapter: 'locks' });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-expired-desktop');
  });

  it('renders the manual-review state at desktop viewport', async () => {
    view.locks = {
      ...view.locks,
      correlation: makeCorrelation(true),
      delivery: null,
      error: null,
    };
    const screen = await renderCard('manual_review', 'locks-paykit', { adapter: 'locks' });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-manual-review-desktop');
  });

  it('renders the payment method picker with the seller-configured rails at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'production',
      orderOverrides: { holdExpiresAt: HOLD_DEADLINE, holdSource: 'checkout' },
    });
    await expect.element(screen.getByRole('button', { name: 'Continue with Paykit' })).toBeInTheDocument();
    await expect.element(screen.getByText(/The item is held for you until/)).toBeInTheDocument();
    await expect
      .element(screen.getByText('Real money. Payments are final and go directly to the seller.'))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText(/Choose how to pay/i)).not.toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-method-picker-desktop');
    view.locks.enabled = true;
  });

  it('renders an auction winner order asking where to ship above the payment methods at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'production',
      orderOverrides: {
        holdExpiresAt: HOLD_DEADLINE,
        auctionAggregateId: 'listing:seller_boots',
        shippingAddressRequired: true,
      },
    });
    await expect.element(screen.getByRole('heading', { name: 'Delivery address' })).toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Continue with Paykit' })).toBeInTheDocument();
    await expect.element(screen.getByText(/The item is held for you until/)).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-auction-winner-address-desktop',
    );
    view.locks.enabled = true;
  });

  it('renders an auction winner order asking where to ship at mobile viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'production',
      viewport: VRT_VIEWPORT_MOBILE,
      orderOverrides: {
        holdExpiresAt: HOLD_DEADLINE,
        auctionAggregateId: 'listing:seller_boots',
        shippingAddressRequired: true,
      },
    });
    await expect.element(screen.getByRole('heading', { name: 'Delivery address' })).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-auction-winner-address-mobile');
    view.locks.enabled = true;
  });

  it('renders an auction winner bitcoin bind paying by the reservation-based deadline before the request activates', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'production',
      orderOverrides: {
        paymentMethod: 'bitcoin',
        paykitRequestState: 'preparing',
        paykitExpiresAt: null,
        holdExpiresAt: HOLD_DEADLINE,
        holdSource: 'bind',
        auctionAggregateId: 'listing:seller_boots',
      },
    });
    await expect.element(screen.getByText('pay by Aug 20, 2026, 9:15 PM.', { exact: false })).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-auction-bitcoin-before-activation-desktop',
    );
    view.locks.enabled = true;
  });

  it('renders an auction winner bitcoin request paying by the activated wallet deadline', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'production',
      orderOverrides: {
        paymentMethod: 'bitcoin',
        paykitRequestState: 'pending',
        paykitDeliveryState: 'delivered',
        paykitExpiresAt: ACTIVATED_REQUEST_DEADLINE,
        holdExpiresAt: HOLD_DEADLINE,
        holdSource: 'bind',
        auctionAggregateId: 'listing:seller_boots',
      },
    });
    await expect.element(screen.getByText('pay by Aug 20, 2026, 9:07 PM.', { exact: false })).toBeInTheDocument();
    await expect.element(screen.getByText('pay by Aug 20, 2026, 9:15 PM', { exact: false })).not.toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-auction-bitcoin-activated-desktop',
    );
    view.locks.enabled = true;
  });

  it('renders the honest empty state when the seller configured no payment methods', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const previous = view.sellerConfig;
    view.sellerConfig = {
      bitcoinAvailable: false,
      bitcoinOfferAvailable: true,
      paypalAvailable: false,
    };
    try {
      const screen = await renderCard('awaiting_entitlement', 'transaction-service', { deployEnv: 'staging' });
      await expect.element(screen.getByText(/has not set up any payment methods/)).toBeInTheDocument();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-method-none-desktop');
    } finally {
      view.sellerConfig = previous;
      view.locks.enabled = true;
    }
  });

  it('renders the bound bitcoin wait state at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'staging',
      orderOverrides: {
        paymentMethod: 'bitcoin',
        paykitRequestState: 'pending',
        holdExpiresAt: HOLD_DEADLINE,
        holdSource: 'bind',
        paykitTotalSats: 1_255,
        merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
        bitcoinPayable: { amountMinor: 1_255, currency: 'SAT', exponent: 0 },
        subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
        shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
        total: { amountMinor: 1_255, currency: 'BTC', exponent: 8 },
      },
    });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-method-bitcoin-desktop');
    view.locks.enabled = true;
  });

  it('renders a seen Bitcoin payment without telling the buyer to pay again', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const deadline = new Date(VRT_FROZEN_NOW_MS + (23 * HOUR_MS + 56 * MINUTE_MS + 41_000)).toISOString();
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'staging',
      orderOverrides: {
        paymentMethod: 'bitcoin',
        paykitRequestState: 'awaiting_seller_confirmation',
        paykitDeliveryState: 'delivered',
        paykitSellerConfirmationDeadline: deadline,
        holdExpiresAt: deadline,
        holdSource: 'bind',
        paykitTotalSats: 1_303,
        merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
        bitcoinPayable: { amountMinor: 1_303, currency: 'SAT', exponent: 0 },
        subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
        shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
        total: { amountMinor: 1_303, currency: 'BTC', exponent: 8 },
      },
    });
    await expect.element(screen.getByText('Payment seen', { exact: true })).toBeInTheDocument();
    await expect.element(screen.getByText(/Open Bitkit to pay/)).not.toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-bitcoin-seen-desktop');
    view.locks.enabled = true;
  });

  it('renders an unconfirmed Bitcoin manual review without calling it confirmed', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('manual_review', 'transaction-service', {
      deployEnv: 'staging',
      adapter: 'paykit',
      isBuyer: true,
      currentUserPubky: 'b'.repeat(52),
      paymentOverrides: { confirmations: 0 },
      orderOverrides: {
        paymentMethod: 'bitcoin',
        paykitRequestState: 'pending',
        paykitDeliveryState: 'delivered',
        holdExpiresAt: '2026-09-29T10:56:41.980Z',
        holdSource: 'bind',
      },
    });
    await expect.element(screen.getByText('Payment received — the seller is reviewing it.')).toBeInTheDocument();
    await expect.element(screen.getByText(/confirmed on-chain/)).not.toBeInTheDocument();
    await expect.element(screen.getByText(/Open Bitkit to pay/)).not.toBeInTheDocument();
    await expect.element(screen.getByText(/Pay by/)).not.toBeInTheDocument();
    await expect.element(screen.getByText('Resolve Bitcoin payment review')).not.toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-bitcoin-review-unconfirmed-desktop',
    );
    view.locks.enabled = true;
  });

  it('renders a seller-confirmed Bitcoin payment apart from its on-chain state', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('confirmed', 'transaction-service', {
      deployEnv: 'staging',
      adapter: 'paykit',
      orderState: 'paid',
      currentUserPubky: 'b'.repeat(52),
      paymentOverrides: { confirmations: 0 },
      orderOverrides: {
        paymentMethod: 'bitcoin',
        paykitRequestState: 'confirmed',
        paykitDeliveryState: 'delivered',
        paykitTotalSats: 1_753,
        merchandiseTotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
        bitcoinPayable: { amountMinor: 1_753, currency: 'SAT', exponent: 0 },
        subtotal: { amountMinor: 1_000, currency: 'BTC', exponent: 8 },
        shipping: { amountMinor: 0, currency: 'BTC', exponent: 8 },
        total: { amountMinor: 1_753, currency: 'BTC', exponent: 8 },
      },
    });
    await expect.element(screen.getByText('Seller confirmed payment')).toBeInTheDocument();
    await expect.element(screen.getByTestId('bitcoin-seller-confirmed-before-chain')).toBeInTheDocument();
    await expect.element(screen.getByText('Payment confirmed', { exact: true })).not.toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-bitcoin-seller-confirmed-desktop',
    );
    view.locks.enabled = true;
  });

  it('renders the buyer paypal report affordances at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'staging',
      orderOverrides: {
        paymentMethod: 'paypal',
        fiatCheckoutUrl: 'https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=seller%40example.com',
        fiatVerification: 'seller-attested',
        holdExpiresAt: HOLD_DEADLINE,
        holdSource: 'bind',
      },
    });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-method-paypal-desktop');
    view.locks.enabled = true;
  });

  it('renders the buyer paypal reported state at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'staging',
      orderOverrides: {
        paymentMethod: 'paypal',
        fiatCheckoutUrl: 'https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=seller%40example.com',
        fiatVerification: 'seller-attested',
        paymentReportedAt: '2026-08-22T12:00:00.000Z',
        fiatTransactionRef: '7AB12345CD678901E',
        holdExpiresAt: HOLD_DEADLINE,
        holdSource: 'bind',
      },
    });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-method-paypal-reported-desktop',
    );
    view.locks.enabled = true;
  });

  it('renders the seller paypal receipt confirmation at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'staging',
      isBuyer: false,
      orderOverrides: {
        paymentMethod: 'paypal',
        fiatCheckoutUrl: 'https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=seller%40example.com',
        fiatVerification: 'seller-attested',
        paymentReportedAt: '2026-08-22T12:00:00.000Z',
        fiatTransactionRef: '7AB12345CD678901E',
      },
    });
    await expect.element(screen.getByText('Confirm payment received')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-method-paypal-confirm-desktop');
    view.locks.enabled = true;
  });

  it('renders the sandbox simulate affordances under the visible sandbox label at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'sandbox');
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-sandbox-awaiting-desktop');
    view.locks.enabled = true;
  });

  it('renders the simulated detected state, which exists only under the sandbox label, at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('detected', 'sandbox');
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-sandbox-detected-desktop');
    view.locks.enabled = true;
  });

  it('renders seller-observed Bitcoin facts and confirmation CTA', async () => {
    const screen = await renderCapturedCard('seller_awaiting_confirmation', false);
    await expect.element(screen.getByText(/Confirm you received/)).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-seller-awaiting-review-desktop',
    );
  });

  it('renders seller manual resolution outcomes and entered context', async () => {
    const screen = await renderCapturedCard('seller_manual_review_held', false);
    await expect.element(screen.getByText('Resolve Bitcoin payment review')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-seller-manual-review-held-desktop',
    );
  });

  it('renders seller late manual resolution from the captured projection', async () => {
    const screen = await renderCapturedCard('seller_manual_review_late', false);
    await expect.element(screen.getByText('Resolve Bitcoin payment review')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-seller-manual-review-late-desktop',
    );
  });

  it('renders buyer projections without seller evidence or controls', async () => {
    const screen = await renderCapturedCard('buyer_manual_review_held', true);
    await expect.element(screen.getByText('Under manual review')).toBeInTheDocument();
    await expect.element(screen.getByText('Payment received — the seller is reviewing it.')).toBeInTheDocument();
    await expect.element(screen.getByText(/on-chain/)).not.toBeInTheDocument();
    await expect.element(screen.getByText('Resolve Bitcoin payment review')).not.toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-buyer-manual-review-redacted-desktop',
    );
  });

  it('suppresses Bitcoin review controls for a non-Bitcoin rail', async () => {
    const screen = await renderCard('manual_review', 'transaction-service', {
      isBuyer: false,
      currentUserPubky: 's'.repeat(52),
      orderOverrides: { paymentMethod: 'paypal' },
      deployEnv: 'staging',
    });
    await expect.element(screen.getByText('Resolve Bitcoin payment review')).not.toBeInTheDocument();
  });

  it('renders late-completion copy for the buyer at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('confirmed', 'transaction-service', {
      deployEnv: 'staging',
      orderState: 'paid',
      orderOverrides: { cancellationReason: 'payment window elapsed' },
    });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-late-completion-buyer-desktop');
    view.locks.enabled = true;
  });

  it('renders late-completion copy for the seller at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('confirmed', 'transaction-service', {
      deployEnv: 'staging',
      isBuyer: false,
      orderState: 'paid',
      orderOverrides: { cancellationReason: 'payment window elapsed' },
    });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-late-completion-seller-desktop',
    );
    view.locks.enabled = true;
  });

  it('renders refund_required copy for the buyer at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('manual_review', 'transaction-service', {
      deployEnv: 'staging',
      currentUserPubky: 'b'.repeat(52),
      orderState: 'cancelled',
      paymentOverrides: { reviewReason: 'refund_required' },
      orderOverrides: { cancellationReason: 'payment window elapsed', paymentMethod: 'bitcoin' },
    });
    await expect.element(screen.getByText(/The seller must return your funds/)).toBeInTheDocument();
    await expect.element(screen.getByText(/Return the observed bitcoin/)).not.toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-refund-required-buyer-desktop');
    view.locks.enabled = true;
  });

  it('renders refund_required seller bitcoin resolution without Paid at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('manual_review', 'transaction-service', {
      deployEnv: 'staging',
      isBuyer: false,
      adapter: 'paykit',
      orderState: 'cancelled',
      paymentOverrides: { reviewReason: 'refund_required', adapter: 'paykit' },
      orderOverrides: { cancellationReason: 'payment window elapsed', paymentMethod: 'bitcoin' },
    });
    await expect.element(screen.getByText('Resolve Bitcoin payment review')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-refund-required-seller-bitcoin-desktop',
    );
    view.locks.enabled = true;
  });

  it('tells an elapsed buyer not to pay a request it could not confirm at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('expired', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'staging',
      orderState: 'cancelled',
      orderOverrides: {
        cancellationReason: 'payment window elapsed',
        paymentMethod: 'bitcoin',
        paykitDeliveryState: 'failed',
      },
    });
    await expect.element(screen.getByTestId('paykit-delivery-failed')).toHaveTextContent("don't pay it");
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-elapsed-unconfirmed-desktop');
    view.locks.enabled = true;
  });

  it('renders a checkout the buyer cancelled at mobile viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('expired', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'staging',
      orderState: 'cancelled',
      orderOverrides: { cancellationReason: 'Changed my mind', paymentMethod: 'bitcoin' },
      viewport: VRT_VIEWPORT_MOBILE,
    });
    await expect.element(screen.getByTestId('buyer-cancelled-note')).toBeVisible();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-buyer-cancelled-mobile');
    view.locks.enabled = true;
  });

  it('renders elapsed unpaid copy at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('expired', 'transaction-service', {
      deployEnv: 'staging',
      orderState: 'cancelled',
      orderOverrides: { cancellationReason: 'payment window elapsed' },
    });
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-elapsed-desktop');
    view.locks.enabled = true;
  });
});

async function renderCapturedCard(scene: keyof typeof projectionSamples, isBuyer: boolean) {
  view.deployEnv = 'staging';
  view.currentUserPubky = isBuyer ? 'b'.repeat(52) : 's'.repeat(52);
  const body = projectionBody(scene);
  const order = marketplaceOrderSchema.parse(toCamelCaseWire(body));
  const screen = await renderForVRT(
    <Harness>
      <MarketplacePaymentStatusCard
        order={order}
        payment={order.payment ?? null}
        isBuyer={isBuyer}
        adapterMode="transaction-service"
        advancePayment={async () => false}
        onPaymentChanged={() => {}}
      />
    </Harness>,
    { viewport: VRT_VIEWPORT_DESKTOP },
  );
  expect(await expectVrtSurface('marketplace-payment-status-card')).toBeInTheDocument();
  return screen;
}

function projectionBody(scene: keyof typeof projectionSamples): Record<string, unknown> {
  const source = projectionSamples[scene].response.body;
  const replacements: Record<string, string> = {
    '<uuid:1>': '018f47d2-6a27-7c23-a49d-000000000001',
    '<uuid:2>': '018f47d2-6a27-7c23-a49d-000000000002',
    '<uuid:3>': '018f47d2-6a27-7c23-a49d-000000000003',
    '<uuid:4>': '018f47d2-6a27-7c23-a49d-000000000004',
    '<uuid:5>': '018f47d2-6a27-7c23-a49d-000000000005',
    '<uuid:6>': '018f47d2-6a27-7c23-a49d-000000000006',
    '<pubky:buyer>': 'b'.repeat(52),
    '<pubky:seller>': 's'.repeat(52),
    '<timestamp:1>': '2026-08-20T20:00:00.000Z',
    '<timestamp:2>': '2026-08-20T21:00:00.000Z',
    '<timestamp:3>': '2026-08-27T20:00:00.000Z',
    '<paykit-reference:1>': 'paykit-reference-1',
    '<paykit-reference:2>': 'paykit-reference-2',
    '<paykit-reference:3>': 'paykit-reference-3',
  };
  return JSON.parse(
    JSON.stringify(source, (_key, value: unknown) =>
      typeof value === 'string' ? (replacements[value] ?? value) : value,
    ),
  ) as Record<string, unknown>;
}

describe('Marketplace payment status card — USDT orders', () => {
  const usdt = (overrides: Record<string, unknown> = {}) => ({
    ...USDT_ORDER_FIELDS,
    createdAt: ORDER_CREATED_AT,
    holdExpiresAt: HOLD_DEADLINE,
    ...overrides,
  });

  it('renders the one Continue with Paykit entry naming Bitcoin or USDT beside PayPal at desktop viewport', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const previousUsdt = view.usdtAvailable;
    const previousConfig = view.sellerConfig;
    // Name Bitcoin, the offer, PayPal, and USDT together. Spreading
    // view.sellerConfig would keep bitcoinAvailable false if an earlier
    // scene left that flag, and the hint would name USDT only.
    view.usdtAvailable = true;
    view.sellerConfig = {
      bitcoinAvailable: true,
      bitcoinOfferAvailable: true,
      paypalAvailable: true,
      usdtAvailable: true,
    };
    try {
      const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
        deployEnv: 'production',
        orderOverrides: { holdExpiresAt: HOLD_DEADLINE, holdSource: 'checkout' },
      });
      await expect.element(screen.getByRole('button', { name: 'Continue with Paykit' })).toBeInTheDocument();
      await expect.element(screen.getByText(/pay in Bitkit with Bitcoin or USDT/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Continue with USDT/ }).elements()).toHaveLength(0);
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
        'payment-status-paykit-method-picker-desktop',
      );
    } finally {
      view.usdtAvailable = previousUsdt;
      view.sellerConfig = previousConfig;
      view.locks.enabled = true;
    }
  });

  it('renders a bound USDT order waiting for the buyer payment at desktop viewport', async () => {
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      orderOverrides: usdt({ paykitDeliveryState: 'delivered' }),
    });
    await expect.element(screen.getByText('Pay exactly 137.000000 USDT')).toBeInTheDocument();
    await expect
      .element(screen.getByTestId('usdt-accept-by'))
      .toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:00 PM.');
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-awaiting-desktop');
  });

  it('renders a bound USDT order waiting for the buyer payment at mobile viewport', async () => {
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      viewport: VRT_VIEWPORT_MOBILE,
      orderOverrides: usdt({ paykitDeliveryState: 'delivered' }),
    });
    await expect.element(screen.getByText('Pay exactly 137.000000 USDT')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-awaiting-mobile');
  });

  it('renders a payment received at inclusion, not yet final, for the buyer at desktop viewport', async () => {
    const screen = await renderCard('confirmed', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      orderOverrides: usdt({ paymentFinality: 'pending' }),
    });
    await expect.element(screen.getByText(/The seller ships once Arbitrum finalizes it/)).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-received-desktop');
  });

  it('renders a payment received at inclusion, not yet final, for the seller at desktop viewport', async () => {
    const screen = await renderCard('confirmed', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      isBuyer: false,
      orderOverrides: usdt({ paymentFinality: 'pending' }),
    });
    await expect.element(screen.getByText(/Don't ship yet/)).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-received-seller-desktop');
  });

  it('renders a final USDT payment for the buyer at desktop viewport', async () => {
    const screen = await renderCard('confirmed', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      orderOverrides: usdt({ paymentFinality: 'final' }),
    });
    await expect.element(screen.getByText('USDT payment confirmed')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-final-desktop');
  });

  it('renders a reorged USDT payment being re-checked for the buyer at desktop viewport', async () => {
    const screen = await renderCard('confirmed', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      orderOverrides: usdt({ paymentFinality: 'reverted' }),
    });
    await expect.element(screen.getByText(/being re-checked on Arbitrum/)).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-rechecking-desktop');
  });

  it('renders a USDT amount mismatch under review for the buyer at desktop viewport', async () => {
    const screen = await renderCard('manual_review', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      orderOverrides: usdt(),
      paymentOverrides: { reviewReason: 'amount_mismatch' },
    });
    await expect
      .element(screen.getByText('The USDT amount does not match. The seller is reviewing it.'))
      .toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-review-desktop');
  });

  const paykit = (overrides: Record<string, unknown> = {}) => ({
    paymentMethod: 'paykit',
    paymentAsset: null,
    acceptedAssets: ['BTC', 'USDT'],
    createdAt: ORDER_CREATED_AT,
    holdExpiresAt: HOLD_DEADLINE,
    paykitDeliveryState: 'delivered',
    ...overrides,
  });

  it('renders a single-bind Paykit order before any payment as a neutral pay-in-Bitkit state at desktop viewport', async () => {
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      orderOverrides: paykit({ paykitRequestState: 'pending' }),
    });
    await expect.element(screen.getByText('Pay in Bitkit (Bitcoin or USDT)')).toBeInTheDocument();
    await expect
      .element(screen.getByTestId('paykit-accept-by'))
      .toHaveTextContent('Approve in Bitkit by Aug 20, 2026, 9:00 PM.');
    await expect.element(screen.getByTestId('paykit-handshake-qr')).toBeVisible();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-paykit-awaiting-desktop');
  });

  it('renders a single-bind Paykit order after its payment deadline, while the item is still held, at desktop viewport', async () => {
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      orderOverrides: paykit({
        paykitRequestState: 'pending',
        createdAt: new Date(VRT_FROZEN_NOW_MS - 30.5 * 60_000).toISOString(),
        paykitExpiresAt: new Date(VRT_FROZEN_NOW_MS - 30_000).toISOString(),
        holdExpiresAt: new Date(VRT_FROZEN_NOW_MS + 30_000).toISOString(),
      }),
    });
    await expect.element(screen.getByTestId('paykit-awaiting-status')).toHaveTextContent(/^Awaiting payment/);
    await expect.element(screen.getByTestId('paykit-accept-by')).not.toBeInTheDocument();
    await expect.element(screen.getByTestId('paykit-usdt-wallet-hint')).not.toBeInTheDocument();
    await expect.element(screen.getByTestId('paykit-handshake-qr')).toBeVisible();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-paykit-approval-over-desktop');
  });

  it('renders a single-bind Paykit order before any payment at mobile viewport', async () => {
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      viewport: VRT_VIEWPORT_MOBILE,
      orderOverrides: paykit({ paykitRequestState: 'pending' }),
    });
    await expect.element(screen.getByText('Pay in Bitkit (Bitcoin or USDT)')).toBeInTheDocument();
    await expect.element(screen.getByTestId('paykit-handshake-qr')).toBeVisible();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-paykit-awaiting-mobile');
  });

  for (const [name, viewport] of [
    ['desktop', VRT_VIEWPORT_DESKTOP],
    ['mobile', VRT_VIEWPORT_MOBILE],
  ] as const) {
    it(`names both payments to the seller of an order paid on both rails on ${name}`, async () => {
      const screen = await renderCard('manual_review', 'transaction-service', {
        adapter: 'paykit',
        deployEnv: 'production',
        isBuyer: false,
        viewport,
        paymentOverrides: { reviewReason: 'amount_mismatch', manualReviewEnteredAt: ORDER_CREATED_AT },
        orderOverrides: paykit({
          paykitRequestState: 'confirmed',
          paykitObservation: {
            txid: 'ab'.repeat(32),
            observedSats: 6173,
            confirmations: 3,
            amountMatched: false,
            disappeared: false,
            otherRailAsset: 'USDT',
            otherRailAmount: 5_250_000,
            otherRailReference: `0x${'cd'.repeat(32)}`,
            paidRailUnknown: true,
          },
        }),
      });
      await expect.element(screen.getByText('5.250000 USDT')).toBeInTheDocument();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
        `payment-status-seller-both-rails-review-${name}`,
      );
    });
  }

  for (const [name, viewport] of [
    ['desktop', VRT_VIEWPORT_DESKTOP],
    ['mobile', VRT_VIEWPORT_MOBILE],
  ] as const) {
    it(`asks the buyer of a single-bind Paykit order to check Bitkit, never claiming non-delivery, when the request reads failed on ${name}`, async () => {
      const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
        adapter: 'paykit',
        deployEnv: 'production',
        viewport,
        orderOverrides: paykit({ paykitRequestState: 'pending', paykitDeliveryState: 'failed' }),
      });
      await expect
        .element(screen.getByTestId('paykit-delivery-failed'))
        .toHaveTextContent("We couldn't confirm the payment request reached Bitkit.");
      await expect.element(screen.getByTestId('paykit-handshake-qr')).toBeVisible();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
        `payment-status-paykit-delivery-unconfirmed-${name}`,
      );
    });
  }

  it('renders a single-bind Paykit order paid in USDT with the USDT copy and the finality wait at desktop viewport', async () => {
    const screen = await renderCard('confirmed', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      orderOverrides: {
        ...USDT_ORDER_FIELDS,
        paymentMethod: 'paykit',
        acceptedAssets: ['BTC', 'USDT'],
        paymentFinality: 'pending',
      },
    });
    await expect.element(screen.getByText(/The seller ships once Arbitrum finalizes it/)).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-paykit-usdt-received-desktop');
  });

  it('renders a single-bind Paykit order paid in Bitcoin with the Bitcoin copy at desktop viewport', async () => {
    const screen = await renderCard('confirmed', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      paymentOverrides: { confirmations: 1 },
      orderOverrides: { paymentMethod: 'paykit', paymentAsset: 'BTC', acceptedAssets: ['BTC', 'USDT'] },
    });
    await expect.element(screen.getByText('₿ Bitcoin')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-paykit-bitcoin-paid-desktop');
  });

  describe('seller resolution of a payment in manual review', () => {
    const REVIEW_ENTERED_AT = '2026-10-09T15:00:00.000Z';
    const confirmedDestination = {
      address: REFUND_FIXTURE_ADDRESS,
      network: 'arbitrum-one' as const,
      asset: 'USDT' as const,
      source: 'buyer_entered',
      confirmedAt: '2026-10-09T16:00:00.000Z',
    };

    async function renderSellerReview(
      options: {
        destination?: boolean;
        viewport?: object;
        refundRequired?: boolean;
        reviewReason?: 'late_settlement';
      } = {},
    ) {
      view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
      const screen = await renderCard('manual_review', 'transaction-service', {
        adapter: 'paykit',
        deployEnv: 'production',
        isBuyer: false,
        viewport: options.viewport,
        ...(options.refundRequired ? { orderState: 'cancelled' as const } : {}),
        orderOverrides: usdt({
          ...(options.destination === false ? {} : { refundDestination: confirmedDestination }),
          ...(options.refundRequired ? { cancellationReason: 'payment window elapsed' } : {}),
        }),
        paymentOverrides: {
          reviewReason: options.reviewReason ?? (options.refundRequired ? 'refund_required' : 'amount_mismatch'),
          manualReviewEnteredAt: REVIEW_ENTERED_AT,
        },
      });
      await expect.element(screen.getByText('Resolve USDT payment review')).toBeInTheDocument();
      return screen;
    }

    it('renders the seller resolution of a USDT payment at desktop viewport', async () => {
      const screen = await renderSellerReview();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-resolve-seller-desktop');
      view.locks.enabled = true;
    });

    it('tells the seller why a late USDT payment needs a decision at desktop viewport', async () => {
      const screen = await renderSellerReview({ reviewReason: 'late_settlement' });
      await expect.element(screen.getByText(/could no longer be paid automatically/)).toBeInTheDocument();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-late-seller-desktop');
      view.locks.enabled = true;
    });

    it('renders a USDT refund with the buyer address and its transaction hash at desktop viewport', async () => {
      const screen = await renderSellerReview();
      await userEvent.selectOptions(screen.getByLabelText('Outcome'), 'refunded');
      await userEvent.type(screen.getByLabelText(/Arbitrum transaction hash/), USDT_RESOLVE_TX_HASH);
      await expect.element(screen.getByText(REFUND_FIXTURE_ADDRESS)).toBeInTheDocument();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-resolve-refund-desktop');
      view.locks.enabled = true;
    });

    it.each([
      ['desktop', undefined],
      ['mobile', VRT_VIEWPORT_MOBILE],
    ])('renders a Bitcoin refund that still needs its reference at %s viewport', async (name, viewport) => {
      view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
      const screen = await renderCard('manual_review', 'transaction-service', {
        adapter: 'paykit',
        deployEnv: 'production',
        isBuyer: false,
        viewport,
        orderOverrides: { paymentMethod: 'paykit', paymentAsset: 'BTC' },
        paymentOverrides: { reviewReason: 'amount_mismatch', manualReviewEnteredAt: REVIEW_ENTERED_AT },
      });
      await userEvent.selectOptions(screen.getByLabelText('Outcome'), 'refunded');
      await expect.element(screen.getByLabelText('External refund reference (required)')).toBeInTheDocument();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
        `payment-status-bitcoin-resolve-refund-${name}`,
      );
      view.locks.enabled = true;
    });

    it('renders a USDT refund while the buyer has not confirmed an address at desktop viewport', async () => {
      const screen = await renderSellerReview({ destination: false });
      await userEvent.selectOptions(screen.getByLabelText('Outcome'), 'refunded');
      await expect.element(screen.getByTestId('usdt-resolution-no-address')).toBeInTheDocument();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
        'payment-status-usdt-resolve-no-address-desktop',
      );
      view.locks.enabled = true;
    });

    it('renders a USDT refund that must be returned, without Paid or an address, at mobile viewport', async () => {
      const screen = await renderSellerReview({
        refundRequired: true,
        destination: false,
        viewport: VRT_VIEWPORT_MOBILE,
      });
      await userEvent.selectOptions(screen.getByLabelText('Outcome'), 'refunded');
      await expect.element(screen.getByTestId('usdt-resolution-reference-error')).toBeInTheDocument();
      await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
        'payment-status-usdt-resolve-refund-required-mobile',
      );
      view.locks.enabled = true;
    });
  });
});

describe('Marketplace payment status card — seller-confirmed payment', () => {
  const PAYPAL_URL = 'https://www.paypal.com/cgi-bin/webscr?cmd=_xclick&business=seller%40example.com';
  // Seen ten minutes before the frozen clock, so the seller window has about 23 hours 50 minutes left.
  const SEEN_AT = new Date(VRT_FROZEN_NOW_MS - 10 * MINUTE_MS).toISOString();
  const SELLER_WINDOW_END = new Date(VRT_FROZEN_NOW_MS - 10 * MINUTE_MS + 24 * HOUR_MS).toISOString();

  it('tells the buyer PayPal reported their payment and the seller confirms it', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'production',
      currentUserPubky: (await fixtures).buyer,
      orderOverrides: {
        paymentMethod: 'paypal',
        fiatCheckoutUrl: PAYPAL_URL,
        paymentConfirmation: 'seller',
        gatewayPaymentSeenAt: SEEN_AT,
        fiatTransactionRef: '7XP31449AB123456C',
        holdExpiresAt: SELLER_WINDOW_END,
        holdSource: 'bind',
      },
    });
    await expect.element(screen.getByText('PayPal reported your payment')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Continue to PayPal/ }).elements()).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Confirm payment received' }).elements()).toHaveLength(0);
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-paypal-seen-buyer-desktop');
    view.locks.enabled = true;
  });

  it('asks the seller to confirm the payment PayPal reported', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'production',
      isBuyer: false,
      orderOverrides: {
        paymentMethod: 'paypal',
        fiatCheckoutUrl: PAYPAL_URL,
        paymentConfirmation: 'seller',
        gatewayPaymentSeenAt: SEEN_AT,
        fiatTransactionRef: '7XP31449AB123456C',
        holdExpiresAt: SELLER_WINDOW_END,
      },
    });
    await expect.element(screen.getByRole('button', { name: 'Confirm payment received' })).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-paypal-seen-seller-desktop');
    view.locks.enabled = true;
  });

  it('tells a seller-confirmed seller what happens before PayPal reports the payment', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      deployEnv: 'production',
      isBuyer: false,
      orderOverrides: { paymentMethod: 'paypal', fiatCheckoutUrl: PAYPAL_URL, paymentConfirmation: 'seller' },
    });
    await expect.element(screen.getByTestId('seller-paypal-awaiting')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-paypal-seller-confirms-awaiting-desktop',
    );
    view.locks.enabled = true;
  });

  it('lets the seller still confirm a PayPal payment the checkout expired on', async () => {
    view.locks = { ...view.locks, enabled: false, correlation: null, delivery: null, error: null };
    const screen = await renderCard('expired', 'transaction-service', {
      deployEnv: 'production',
      isBuyer: false,
      orderState: 'cancelled',
      orderOverrides: {
        paymentMethod: 'paypal',
        fiatCheckoutUrl: PAYPAL_URL,
        paymentConfirmation: 'seller',
        gatewayPaymentSeenAt: SEEN_AT,
        fiatTransactionRef: '7XP31449AB123456C',
        receiptId: null,
        cancellationReason: 'payment window elapsed',
      },
    });
    await expect.element(screen.getByTestId('paypal-seen-expired-seller')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot(
      'payment-status-paypal-seen-expired-seller-desktop',
    );
    view.locks.enabled = true;
  });

  const usdtWaiting = {
    ...USDT_ORDER_FIELDS,
    paymentMethod: 'paykit',
    acceptedAssets: ['BTC', 'USDT'],
    paymentFinality: 'pending',
    paymentConfirmation: 'seller',
    paykitRequestState: 'awaiting_seller_confirmation',
    paykitSellerConfirmationEnteredAt: SEEN_AT,
    paykitSellerConfirmationDeadline: SELLER_WINDOW_END,
    holdExpiresAt: SELLER_WINDOW_END,
  };

  it('tells the buyer their USDT payment waits for the seller', async () => {
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      paykitServerApi: 'upstream',
      currentUserPubky: (await fixtures).buyer,
      orderOverrides: usdtWaiting,
    });
    await expect.element(screen.getByTestId('usdt-phase-copy')).toBeInTheDocument();
    expect(screen.getByTestId('usdt-payment-awaiting').elements()).toHaveLength(0);
    await expect.element(screen.getByTestId('usdt-seller-confirms-by')).toHaveTextContent(/^Seller confirms by /);
    expect(screen.getByTestId('seller-bitcoin-confirm-prompt').elements()).toHaveLength(0);
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-seen-buyer-desktop');
  });

  it('asks the seller to confirm a USDT payment that waits for them', async () => {
    const screen = await renderCard('awaiting_entitlement', 'transaction-service', {
      adapter: 'paykit',
      deployEnv: 'production',
      paykitServerApi: 'upstream',
      isBuyer: false,
      orderOverrides: {
        ...usdtWaiting,
        paykitObservation: {
          txid: USDT_RESOLVE_TX_HASH,
          asset: 'USDT',
          observedUnits: 137_000_000,
          confirmations: 3,
          amountMatched: true,
          disappeared: false,
          observedAt: SEEN_AT,
        },
      },
    });
    await expect.element(screen.getByTestId('seller-bitcoin-confirm-prompt')).toBeInTheDocument();
    await expect(screen.getByTestId(VRT_ROOT_TESTID)).toMatchScreenshot('payment-status-usdt-seen-seller-desktop');
  });
});
