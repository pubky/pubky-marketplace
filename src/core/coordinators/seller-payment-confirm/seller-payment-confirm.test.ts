import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceApplication } from '@/application/commerce/commerce';
import type { CommerceAdapterMode } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { SellerPaymentConfirmCoordinator } from '@/coordinators/seller-payment-confirm/seller-payment-confirm';
import { SELLER_AUTO_CONFIRM_INTERVAL_MS, SELLER_MODE_RECHECK_INTERVAL_MS } from '@/libs/commerce/seller-auto-confirm';
import { Logger } from '@/libs/logger/logger';
import { MarketplaceGatewayService } from '@/services/marketplace/marketplace';
import { MarketplaceTransactionService } from '@/services/marketplace/marketplace-transaction';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { createOrderFixture } from '@/test/fixtures/commerce/orders';
import { mockSession } from '@/test-utils/pubky';

const commerceConfig = vi.hoisted(() => ({ mode: 'locks-paykit' as CommerceAdapterMode }));

vi.mock('@/config/commerce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/commerce')>();
  return { ...actual, getCommerceAdapterMode: () => commerceConfig.mode };
});

vi.mock('@/libs/runtime-config/runtime-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/libs/runtime-config/runtime-config')>();
  // Notification polling may ignore visibility; confirmations never do.
  return { ...actual, getNotificationRespectPageVisibility: () => false };
});

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('SellerPaymentConfirmCoordinator', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    SellerPaymentConfirmCoordinator.resetInstance();
    useAuthStore.getState().reset();
    useCommerceStore.getState().reset();
    commerceConfig.mode = 'locks-paykit';
    vi.spyOn(CommerceController, 'hasActiveMarketplaceSession').mockReturnValue(true);
    vi.spyOn(CommerceController, 'fetchPaymentConfirmationMode').mockResolvedValue('seller');
  });

  afterEach(() => {
    SellerPaymentConfirmCoordinator.resetInstance();
    setVisibility('visible');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pauses payment confirmation on /complete-profile', async () => {
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockResolvedValue([]);
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/complete-profile');
    await coordinator.start();
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS * 2);
    expect(pass).not.toHaveBeenCalled();
  });
  it('runs a confirmation pass on start and on every interval while signed in', async () => {
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockResolvedValue([]);
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();
    expect(pass).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    expect(pass).toHaveBeenCalledTimes(2);

    coordinator.stop();
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS * 2);
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it('never runs signed out, and a failed pass does not stop the next one', async () => {
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockRejectedValue(new Error('down'));
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace');
    await coordinator.start();
    await flushPromises();
    expect(pass).not.toHaveBeenCalled();

    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    await flushPromises();
    expect(pass).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it('pauses while the Shop is hidden, whatever the notification polling setting', async () => {
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockResolvedValue([]);
    setVisibility('hidden');
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS * 2);
    expect(pass).not.toHaveBeenCalled();

    setVisibility('visible');
    await flushPromises();
    expect(pass).toHaveBeenCalledTimes(1);
  });

  it('never starts a pass while the previous one is still running', async () => {
    let finish: (confirmed: string[]) => void = () => {};
    const pass = vi
      .spyOn(CommerceController, 'autoConfirmSellerPayments')
      .mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS * 3);
    expect(pass).toHaveBeenCalledTimes(1);

    finish([]);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it('keeps the setting in step with other tabs while it runs', async () => {
    const unsubscribe = vi.fn();
    const subscribe = vi
      .spyOn(CommerceController, 'subscribeSellerPaymentAutoConfirmSync')
      .mockReturnValue(unsubscribe);
    vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockResolvedValue([]);
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.start();
    await coordinator.start();
    expect(subscribe).toHaveBeenCalledTimes(1);

    SellerPaymentConfirmCoordinator.resetInstance();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it.each(['automatic', null] as const)(
    'runs one drain pass when paymentConfirmation is %s and stops order polling while keeping bounded health rechecks',
    async (mode) => {
      const fetchMode = vi.spyOn(CommerceController, 'fetchPaymentConfirmationMode').mockResolvedValue(mode);
      const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockImplementation(async (options) => {
        options?.onPassComplete?.({ checkedOrders: true, hasRemainingSellerConfirmed: false });
        return [];
      });
      useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
      const coordinator = SellerPaymentConfirmCoordinator.getInstance();
      await coordinator.setRoute('/marketplace/orders');
      await coordinator.start();
      await flushPromises();

      expect(fetchMode).toHaveBeenCalledTimes(1);
      expect(pass).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS * 5);
      // Order polling stays stopped; only bounded 60s health rechecks run (+60s and +120s).
      expect(fetchMode).toHaveBeenCalledTimes(3);
      expect(pass).toHaveBeenCalledTimes(1);
    },
  );

  it('drains orders already frozen in seller-confirmed mode even when global paymentConfirmation is automatic, then stops polling', async () => {
    const seller = 's'.repeat(52);
    const frozenOrder = createOrderFixture('pending_payment', {
      id: '00000000-0000-4000-8000-000000000911',
      sellerPubky: seller,
      paymentMethod: 'paykit',
      paymentConfirmation: 'seller',
      paykitRequestState: 'detected',
    });
    const frozenReady = {
      ...frozenOrder,
      paykitRequestState: 'awaiting_seller_confirmation' as const,
      paykitObservation: { amountMatched: true, disappeared: false },
    };
    const automaticOrder = createOrderFixture('pending_payment', {
      id: '00000000-0000-4000-8000-000000000912',
      sellerPubky: seller,
      paymentMethod: 'paykit',
      paymentConfirmation: 'automatic',
      paykitRequestState: 'awaiting_seller_confirmation',
    });

    vi.spyOn(CommerceApplication, 'hasActiveMarketplaceSession').mockReturnValue(true);
    const fetchMode = vi.spyOn(CommerceController, 'fetchPaymentConfirmationMode').mockResolvedValue('automatic');
    const getOrderList = vi
      .spyOn(MarketplaceGatewayService, 'getOrderList')
      .mockResolvedValueOnce({ orders: [frozenOrder, automaticOrder], parseErrors: [] })
      .mockResolvedValueOnce({ orders: [frozenReady, automaticOrder], parseErrors: [] });
    vi.spyOn(MarketplaceGatewayService, 'getOrder').mockResolvedValue(frozenReady);
    const confirmPaykit = vi
      .spyOn(MarketplaceGatewayService, 'confirmBitcoinPayment')
      .mockResolvedValue({ order: null, confirmation: {} as never });

    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: seller, hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    // Pass 1 sees the open frozen seller-confirmed order still in 'detected' state -> keeps draining.
    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(getOrderList).toHaveBeenCalledTimes(1);
    expect(confirmPaykit).not.toHaveBeenCalled();

    // Pass 2 confirms the frozen order once it reaches awaiting_seller_confirmation and ignores the automatic order.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(getOrderList).toHaveBeenCalledTimes(2);
    expect(confirmPaykit).toHaveBeenCalledTimes(1);
    expect(confirmPaykit).toHaveBeenCalledWith(seller, frozenOrder.id, expect.any(String), false, {
      signal: expect.any(AbortSignal),
    });

    // Zero open seller-confirmed orders remain -> coordinator latches inactive with no further polling.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS * 5);
    expect(getOrderList).toHaveBeenCalledTimes(2);
  });

  it('keeps draining when getOrderList reports parseErrors and confirms once the malformed row recovers', async () => {
    const seller = 's'.repeat(52);
    const recoveredOrder = createOrderFixture('pending_payment', {
      id: '00000000-0000-4000-8000-000000000913',
      sellerPubky: seller,
      paymentMethod: 'paykit',
      paymentConfirmation: 'seller',
      paykitRequestState: 'awaiting_seller_confirmation',
    });
    const recoveredFull = {
      ...recoveredOrder,
      paykitObservation: { amountMatched: true, disappeared: false },
    };

    vi.spyOn(CommerceApplication, 'hasActiveMarketplaceSession').mockReturnValue(true);
    const fetchMode = vi.spyOn(CommerceController, 'fetchPaymentConfirmationMode').mockResolvedValue('automatic');
    const getOrderList = vi
      .spyOn(MarketplaceGatewayService, 'getOrderList')
      .mockResolvedValueOnce({
        orders: [],
        parseErrors: [
          {
            kind: 'parse_error',
            index: 0,
            orderId: recoveredOrder.id,
            issues: [{ path: 'orders[0].payment.reviewReason', message: 'invalid' }],
          },
        ],
      })
      .mockResolvedValueOnce({ orders: [recoveredOrder], parseErrors: [] });
    vi.spyOn(MarketplaceGatewayService, 'getOrder').mockResolvedValue(recoveredFull);
    const confirmPaykit = vi
      .spyOn(MarketplaceGatewayService, 'confirmBitcoinPayment')
      .mockResolvedValue({ order: null, confirmation: {} as never });

    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: seller, hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    // Pass 1 had orders: [] with non-empty parseErrors -> must NOT latch inactive.
    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(getOrderList).toHaveBeenCalledTimes(1);
    expect(confirmPaykit).not.toHaveBeenCalled();

    // Pass 2 sees the recovered frozen seller-confirmed order, confirms it, and drains cleanly to inactive.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(getOrderList).toHaveBeenCalledTimes(2);
    expect(confirmPaykit).toHaveBeenCalledTimes(1);
    expect(confirmPaykit).toHaveBeenCalledWith(seller, recoveredOrder.id, expect.any(String), false, {
      signal: expect.any(AbortSignal),
    });

    // Zero open seller-confirmed orders and zero parseErrors remain -> stops polling.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS * 5);
    expect(getOrderList).toHaveBeenCalledTimes(2);
  });

  it('stays completely inert without an active marketplace session and starts when a session connects', async () => {
    const hasSession = vi.spyOn(CommerceController, 'hasActiveMarketplaceSession').mockReturnValue(false);
    const fetchMode = vi.spyOn(CommerceController, 'fetchPaymentConfirmationMode').mockResolvedValue('seller');
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockResolvedValue([]);
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS * 3);

    expect(fetchMode).not.toHaveBeenCalled();
    expect(pass).not.toHaveBeenCalled();

    hasSession.mockReturnValue(true);
    useCommerceStore.getState().setMarketplaceSession({
      pubky: 's'.repeat(52),
      capabilities: '/pub/pubky.app/:rw',
      issuedAt: '2026-11-27T00:00:00.000Z',
      expiresAt: '2026-11-28T00:00:00.000Z',
    });
    await flushPromises();

    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(pass).toHaveBeenCalledTimes(1);
  });

  it.each(['sandbox', 'unavailable'] as const)('stays completely inert in %s mode', async (mode) => {
    commerceConfig.mode = mode;
    const fetchMode = vi.spyOn(CommerceController, 'fetchPaymentConfirmationMode').mockResolvedValue('seller');
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockResolvedValue([]);
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS * 2);

    expect(fetchMode).not.toHaveBeenCalled();
    expect(pass).not.toHaveBeenCalled();
  });

  it('retries mode detection on the next interval if the initial /health check fails transiently', async () => {
    const fetchMode = vi
      .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
      .mockRejectedValueOnce(new Error('health down'))
      .mockResolvedValueOnce('seller');
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockResolvedValue([]);
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(pass).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();

    expect(fetchMode).toHaveBeenCalledTimes(2);
    expect(pass).toHaveBeenCalledTimes(1);
  });

  it('re-checks deployment mode when marketplaceSession changes after latching inactive', async () => {
    const fetchMode = vi
      .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
      .mockResolvedValueOnce('automatic')
      .mockResolvedValueOnce('seller');
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockImplementation(async (options) => {
      options?.onPassComplete?.({ checkedOrders: true, hasRemainingSellerConfirmed: false });
      return [];
    });
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    // One drain pass runs under automatic mode, finds zero seller-confirmed orders, and stops order polling.
    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(pass).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    expect(pass).toHaveBeenCalledTimes(1);

    useCommerceStore.getState().setMarketplaceSession({
      pubky: 's'.repeat(52),
      capabilities: '/pub/pubky.app/:rw',
      issuedAt: '2026-11-27T01:00:00.000Z',
      expiresAt: '2026-11-28T01:00:00.000Z',
    });
    await flushPromises();

    expect(fetchMode).toHaveBeenCalledTimes(2);
    expect(pass).toHaveBeenCalledTimes(2);

    // Now in seller mode, regular interval polling continues.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(pass).toHaveBeenCalledTimes(3);
  });

  it('stays unchecked and retries after a valid-JSON 503 /health response', async () => {
    vi.spyOn(Logger, 'error').mockImplementation(() => {});
    vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    vi.mocked(CommerceController.fetchPaymentConfirmationMode).mockRestore();
    MarketplaceTransactionService.resetHealthCache();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'error' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'ok', payment_confirmation: 'seller' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockResolvedValue([]);
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(pass).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(pass).toHaveBeenCalledTimes(1);
    MarketplaceTransactionService.resetHealthCache();
  });

  it('ignores a stale in-flight mode result if marketplaceSession changes mid-check', async () => {
    const firstMode = Promise.withResolvers<'seller' | 'automatic' | null>();
    const fetchMode = vi
      .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
      .mockReturnValueOnce(firstMode.promise)
      .mockResolvedValueOnce('seller');
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockResolvedValue([]);
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(1);

    // Session replaces while the initial /health check is still suspended.
    useCommerceStore.getState().setMarketplaceSession({
      pubky: 's'.repeat(52),
      capabilities: '/pub/pubky.app/:rw',
      issuedAt: '2026-11-27T02:00:00.000Z',
      expiresAt: '2026-11-28T02:00:00.000Z',
    });

    // Old mode check settles as automatic; it must NOT latch inactive for the replacement session.
    firstMode.resolve('automatic');
    await flushPromises();
    await flushPromises();

    expect(fetchMode).toHaveBeenCalledTimes(2);
    expect(pass).toHaveBeenCalledTimes(1);
  });

  it.each(['visibility', 'focus', 'route'] as const)(
    'resumes seller confirmation without reload or session change when service returns to seller mode (%s trigger)',
    async (trigger) => {
      const seller = 's'.repeat(52);
      const newOrder = createOrderFixture('pending_payment', {
        id: '00000000-0000-4000-8000-000000000951',
        sellerPubky: seller,
        paymentMethod: 'paykit',
        paymentConfirmation: 'seller',
        paykitRequestState: 'awaiting_seller_confirmation',
      });
      const newOrderFull = {
        ...newOrder,
        paykitObservation: { amountMatched: true, disappeared: false },
      };

      vi.spyOn(CommerceApplication, 'hasActiveMarketplaceSession').mockReturnValue(true);
      const fetchMode = vi
        .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
        .mockResolvedValueOnce('automatic')
        .mockResolvedValue('seller');
      const getOrderList = vi
        .spyOn(MarketplaceGatewayService, 'getOrderList')
        .mockResolvedValueOnce({ orders: [], parseErrors: [] })
        .mockResolvedValue({ orders: [newOrder], parseErrors: [] });
      vi.spyOn(MarketplaceGatewayService, 'getOrder').mockResolvedValue(newOrderFull);
      const confirmPaykit = vi
        .spyOn(MarketplaceGatewayService, 'confirmBitcoinPayment')
        .mockResolvedValue({ order: null, confirmation: {} as never });

      useAuthStore.getState().init({ session: mockSession(), currentUserPubky: seller, hasProfile: true });
      const coordinator = SellerPaymentConfirmCoordinator.getInstance();
      await coordinator.setRoute('/marketplace/orders');
      await coordinator.start();
      await flushPromises();

      // Drained automatic mode stops /orders polling.
      expect(fetchMode).toHaveBeenCalledTimes(1);
      expect(getOrderList).toHaveBeenCalledTimes(1);
      expect(confirmPaykit).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
      expect(getOrderList).toHaveBeenCalledTimes(1);

      // Service is now back in seller mode; trigger detection without reload, session change, or setting toggle.
      if (trigger === 'visibility') {
        setVisibility('hidden');
        setVisibility('visible');
      } else if (trigger === 'focus') {
        window.dispatchEvent(new Event('focus'));
      } else {
        await coordinator.setRoute('/marketplace/dashboard');
      }
      await flushPromises();
      await flushPromises();

      expect(fetchMode).toHaveBeenCalledTimes(2);
      expect(getOrderList).toHaveBeenCalledTimes(2);
      expect(confirmPaykit).toHaveBeenCalledTimes(1);
      expect(confirmPaykit).toHaveBeenCalledWith(seller, newOrder.id, expect.any(String), false, {
        signal: expect.any(AbortSignal),
      });

      // Normal 30s order polling stays active after resuming.
      await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
      await flushPromises();
      expect(getOrderList).toHaveBeenCalledTimes(3);
    },
  );

  it('resumes seller confirmation while staying visible on the same route via the periodic health probe', async () => {
    const seller = 's'.repeat(52);
    const newOrder = createOrderFixture('pending_payment', {
      id: '00000000-0000-4000-8000-000000000952',
      sellerPubky: seller,
      paymentMethod: 'paykit',
      paymentConfirmation: 'seller',
      paykitRequestState: 'awaiting_seller_confirmation',
    });
    const newOrderFull = {
      ...newOrder,
      paykitObservation: { amountMatched: true, disappeared: false },
    };

    vi.spyOn(CommerceApplication, 'hasActiveMarketplaceSession').mockReturnValue(true);
    const fetchMode = vi
      .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
      .mockResolvedValueOnce('automatic')
      .mockResolvedValue('seller');
    const getOrderList = vi
      .spyOn(MarketplaceGatewayService, 'getOrderList')
      .mockResolvedValueOnce({ orders: [], parseErrors: [] })
      .mockResolvedValue({ orders: [newOrder], parseErrors: [] });
    vi.spyOn(MarketplaceGatewayService, 'getOrder').mockResolvedValue(newOrderFull);
    const confirmPaykit = vi
      .spyOn(MarketplaceGatewayService, 'confirmBitcoinPayment')
      .mockResolvedValue({ order: null, confirmation: {} as never });

    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: seller, hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(getOrderList).toHaveBeenCalledTimes(1);

    // Before the 60s health probe elapses, zero extra /health or /orders calls occur.
    await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS - 1);
    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(getOrderList).toHaveBeenCalledTimes(1);

    // At 60s, the visible health probe detects seller mode, confirms the new order, and resumes 30s polling.
    await vi.advanceTimersByTimeAsync(1);
    await flushPromises();
    await flushPromises();

    expect(fetchMode).toHaveBeenCalledTimes(2);
    expect(getOrderList).toHaveBeenCalledTimes(2);
    expect(confirmPaykit).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(getOrderList).toHaveBeenCalledTimes(3);
  });

  it('does not run background health probes while the tab is hidden in drained automatic mode', async () => {
    const fetchMode = vi.spyOn(CommerceController, 'fetchPaymentConfirmationMode').mockResolvedValue('automatic');
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockImplementation(async (options) => {
      options?.onPassComplete?.({ checkedOrders: true, hasRemainingSellerConfirmed: false });
      return [];
    });
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(pass).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS * 5);
    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(pass).toHaveBeenCalledTimes(1);
  });

  it('recovers after transient health errors while drained and resumes when the service returns seller', async () => {
    vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const fetchMode = vi
      .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
      .mockResolvedValueOnce('automatic')
      .mockRejectedValueOnce(new Error('health 503'))
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValue('seller');
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockImplementation(async (options) => {
      options?.onPassComplete?.({ checkedOrders: true, hasRemainingSellerConfirmed: false });
      return [];
    });

    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(pass).toHaveBeenCalledTimes(1);

    // Two transient health failures do not call /orders and do not kill the watcher.
    await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(2);
    expect(pass).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(3);
    expect(pass).toHaveBeenCalledTimes(1);

    // Third probe succeeds with 'seller' -> resumes order polling immediately.
    await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS);
    await flushPromises();
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(4);
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it.each(['stop', 'logout'] as const)(
    'cleans up listeners/timers and fences an in-flight health recheck on %s',
    async (action) => {
      const pendingRecheck = Promise.withResolvers<'seller' | 'automatic' | null>();
      const fetchMode = vi
        .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
        .mockResolvedValueOnce('automatic')
        .mockReturnValueOnce(pendingRecheck.promise)
        .mockResolvedValue('seller');
      const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockImplementation(async (options) => {
        options?.onPassComplete?.({ checkedOrders: true, hasRemainingSellerConfirmed: false });
        return [];
      });

      useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
      const coordinator = SellerPaymentConfirmCoordinator.getInstance();
      await coordinator.setRoute('/marketplace/orders');
      await coordinator.start();
      await flushPromises();

      // Trigger an in-flight health recheck on focus.
      window.dispatchEvent(new Event('focus'));
      await flushPromises();
      expect(fetchMode).toHaveBeenCalledTimes(2);
      expect(pass).toHaveBeenCalledTimes(1);

      if (action === 'stop') {
        coordinator.stop();
      } else {
        useAuthStore.getState().reset();
      }

      // Stale in-flight health check resolves 'seller' AFTER stop/logout -> must NOT resume polling or reschedule.
      pendingRecheck.resolve('seller');
      await flushPromises();
      await flushPromises();

      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS * 3);
      await flushPromises();

      expect(fetchMode).toHaveBeenCalledTimes(2);
      expect(pass).toHaveBeenCalledTimes(1);
    },
  );

  it('fences an in-flight health recheck across a direct account switch without leaking seller mode to the next account', async () => {
    const accountA = 'a'.repeat(52);
    const accountB = 'b'.repeat(52);
    const staleRecheckA = Promise.withResolvers<'seller' | 'automatic' | null>();
    const fetchMode = vi
      .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
      .mockResolvedValueOnce('automatic')
      .mockReturnValueOnce(staleRecheckA.promise)
      .mockResolvedValue('automatic');
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockImplementation(async (options) => {
      options?.onPassComplete?.({ checkedOrders: true, hasRemainingSellerConfirmed: false });
      return [];
    });

    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: accountA, hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    // Start A's health recheck via focus.
    window.dispatchEvent(new Event('focus'));
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(2);
    expect(pass).toHaveBeenCalledTimes(1);

    // Direct account switch A -> B while A's health check is suspended.
    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: accountB, hasProfile: true });
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(3);
    expect(pass).toHaveBeenCalledTimes(2);

    // A's stale health check resolves as 'seller': must NOT flip B out of automatic mode or poll /orders for B.
    staleRecheckA.resolve('seller');
    await flushPromises();
    await flushPromises();

    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it('notices seller -> automatic transition with an empty queue on the bounded recheck cadence, stops order polling, and resumes if seller returns', async () => {
    const fetchMode = vi
      .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
      .mockResolvedValueOnce('seller')
      .mockResolvedValueOnce('automatic')
      .mockResolvedValueOnce('automatic')
      .mockResolvedValue('seller');
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockImplementation(async (options) => {
      options?.onPassComplete?.({ checkedOrders: true, hasRemainingSellerConfirmed: false });
      return [];
    });

    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    // t = 0s: initial health check ('seller') + first confirmation pass.
    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(pass).toHaveBeenCalledTimes(1);

    // t = 30s: still within 60s recheck interval -> runs pass #2 with no extra /health call.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(pass).toHaveBeenCalledTimes(2);

    // t = 60s: bounded mode recheck sees 'automatic', drains empty queue (pass #3), and stops 30s order polling.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(2);
    expect(pass).toHaveBeenCalledTimes(3);

    // t = 120s: health watcher rechecks ('automatic'); zero /orders passes run while inactive.
    await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(3);
    expect(pass).toHaveBeenCalledTimes(3);

    // t = 180s: service switches back to 'seller' -> health watcher detects it and resumes order polling.
    await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS);
    await flushPromises();
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(4);
    expect(pass).toHaveBeenCalledTimes(4);

    // 30s order polling is active again without another immediate health check.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(4);
    expect(pass).toHaveBeenCalledTimes(5);
  });

  it('drains queued frozen seller-confirmed orders when an active seller tab sees seller -> automatic, then stops order polling and keeps watching health', async () => {
    const seller = 's'.repeat(52);
    const queuedOrder = createOrderFixture('pending_payment', {
      id: '00000000-0000-4000-8000-000000000961',
      sellerPubky: seller,
      paymentMethod: 'paykit',
      paymentConfirmation: 'seller',
      paykitRequestState: 'detected',
    });
    const queuedReady = {
      ...queuedOrder,
      paykitRequestState: 'awaiting_seller_confirmation' as const,
      paykitObservation: { amountMatched: true, disappeared: false },
    };

    vi.spyOn(CommerceApplication, 'hasActiveMarketplaceSession').mockReturnValue(true);
    const fetchMode = vi
      .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
      .mockResolvedValueOnce('seller')
      .mockResolvedValueOnce('automatic')
      .mockResolvedValueOnce('automatic')
      .mockResolvedValue('seller');
    const getOrderList = vi
      .spyOn(MarketplaceGatewayService, 'getOrderList')
      .mockResolvedValueOnce({ orders: [queuedOrder], parseErrors: [] }) // t = 0s (seller)
      .mockResolvedValueOnce({ orders: [queuedOrder], parseErrors: [] }) // t = 30s (seller)
      .mockResolvedValueOnce({ orders: [queuedOrder], parseErrors: [] }) // t = 60s (switches to draining, still open)
      .mockResolvedValueOnce({ orders: [queuedReady], parseErrors: [] }) // t = 90s (draining confirms and finishes)
      .mockResolvedValue({ orders: [], parseErrors: [] });
    vi.spyOn(MarketplaceGatewayService, 'getOrder').mockResolvedValue(queuedReady);
    const confirmPaykit = vi
      .spyOn(MarketplaceGatewayService, 'confirmBitcoinPayment')
      .mockResolvedValue({ order: null, confirmation: {} as never });

    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: seller, hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    // t = 0s, 30s: polling in seller mode.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(1);
    expect(getOrderList).toHaveBeenCalledTimes(2);

    // t = 60s: mode flips to 'automatic' -> transitions to 'draining', sees open order still 'detected', keeps polling.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(2);
    expect(getOrderList).toHaveBeenCalledTimes(3);
    expect(confirmPaykit).not.toHaveBeenCalled();

    // t = 90s: queued order reaches awaiting_seller_confirmation -> confirmed, queue drained, transitions to inactive.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(getOrderList).toHaveBeenCalledTimes(4);
    expect(confirmPaykit).toHaveBeenCalledTimes(1);
    expect(confirmPaykit).toHaveBeenCalledWith(seller, queuedOrder.id, expect.any(String), false, {
      signal: expect.any(AbortSignal),
    });

    // t = 150s: zero /orders polling while inactive; bounded health watcher checks and sees 'automatic'.
    await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(3);
    expect(getOrderList).toHaveBeenCalledTimes(4);

    // t = 210s: service switches back to 'seller' -> resumes order polling automatically.
    await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS);
    await flushPromises();
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(4);
    expect(getOrderList).toHaveBeenCalledTimes(5);
  });

  it('keeps confirming orders and backs off health checks on a transient /health failure while active in seller mode', async () => {
    vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const fetchMode = vi
      .spyOn(CommerceController, 'fetchPaymentConfirmationMode')
      .mockResolvedValueOnce('seller')
      .mockRejectedValueOnce(new Error('health 503'))
      .mockResolvedValue('automatic');
    const pass = vi.spyOn(CommerceController, 'autoConfirmSellerPayments').mockImplementation(async (options) => {
      options?.onPassComplete?.({ checkedOrders: true, hasRemainingSellerConfirmed: false });
      return [];
    });

    useAuthStore.getState().init({ session: mockSession(), currentUserPubky: 's'.repeat(52), hasProfile: true });
    const coordinator = SellerPaymentConfirmCoordinator.getInstance();
    await coordinator.setRoute('/marketplace/orders');
    await coordinator.start();
    await flushPromises();

    // t = 30s (no health check), t = 60s (health fails transiently; confirmation pass STILL runs!).
    await vi.advanceTimersByTimeAsync(SELLER_MODE_RECHECK_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(2);
    expect(pass).toHaveBeenCalledTimes(3);

    // t = 90s: backed off (no immediate health retry on every 30s tick), confirmation pass still runs.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(2);
    expect(pass).toHaveBeenCalledTimes(4);

    // t = 120s: next bounded recheck succeeds with 'automatic' -> drains and stops order polling.
    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(fetchMode).toHaveBeenCalledTimes(3);
    expect(pass).toHaveBeenCalledTimes(5);

    await vi.advanceTimersByTimeAsync(SELLER_AUTO_CONFIRM_INTERVAL_MS);
    await flushPromises();
    expect(pass).toHaveBeenCalledTimes(5);
  });
});
