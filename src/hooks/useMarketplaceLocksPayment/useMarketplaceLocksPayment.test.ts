import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import type { LocksAdmissionView } from '@/libs/commerce/locks-lifecycle';
import { LOCKS_SUBMIT_RATE_LIMITED_COPY, LOCKS_SUBMIT_REFUSAL_COPY } from '@/libs/commerce/locks-submit-refusal';
import type { CommerceDigitalLock } from '@/libs/commerce/marketplace-records';
import { COMMERCE_ACTIVE_CHECKOUT_POLL_INTERVAL_MS } from '@/libs/commerce/polling';
import { AppError } from '@/libs/error/error';
import { ClientErrorCode, RateLimitErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { createOrderFixture, createPaymentFixture } from '@/test/fixtures/commerce/orders';
import { useMarketplaceLocksPayment } from './useMarketplaceLocksPayment';

const SELLER = 's'.repeat(52);

const config = vi.hoisted(() => ({
  mode: 'locks-paykit' as string,
  locksUrl: 'https://locks.example.com' as string | null,
  pollIntervalMs: 50,
}));

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return {
    ...actual,
    getCommerceAdapterMode: () => config.mode,
    getLocksUrl: () => config.locksUrl,
    isLocksPaymentAvailable: (mode = config.mode) => mode === 'locks-paykit' && config.locksUrl !== null,
    getCommercePollIntervalMs: () => config.pollIntervalMs,
  };
});

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getMarketplaceLocksCorrelation: vi.fn(),
    fetchMarketplaceLocksAdmission: vi.fn(),
    beginMarketplaceLocksPayment: vi.fn(),
    getMarketplaceOrder: vi.fn(),
    unlockMarketplaceLocksContent: vi.fn(),
  },
}));

vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));

vi.mock('@/libs/logger/logger', () => ({
  Logger: { error: vi.fn(), warn: vi.fn() },
}));

const digitalLock: CommerceDigitalLock = {
  policyUri: `pubky://${SELLER}/pub/locks.app/${'0'.repeat(52)}.json`,
  criterionId: 'criterion-1',
  contentPath: 'premium.txt',
  resourceHash: 'a'.repeat(64),
  minimumConfirmations: 1,
};

function makeCorrelation(registered: boolean, windowExpiresAt: string | null = null) {
  return {
    id: `b:${'p'}`,
    owner_id: 'b'.repeat(52),
    payment_id: '018f47d2-6a27-7c23-a49d-00000000012d',
    order_id: '018f47d2-6a27-7c23-a49d-000000000001',
    seller_pubky: SELLER,
    bundle_id: '000G40R40M30E209185GR38E1W',
    policy_uri: digitalLock.policyUri,
    criterion_id: 'criterion-1',
    content_path: 'premium.txt',
    resource_hash: 'a'.repeat(64),
    window_expires_at: windowExpiresAt,
    registered,
    created_at: 1,
    updated_at: 1,
  };
}

describe('useMarketplaceLocksPayment', () => {
  const order = createOrderFixture('pending_payment');
  const payment = createPaymentFixture('awaiting_entitlement');

  beforeEach(() => {
    vi.clearAllMocks();
    config.mode = 'locks-paykit';
    config.pollIntervalMs = 50;
    config.locksUrl = 'https://locks.example.com';
    vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(null);
    vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mockResolvedValue(null);
  });

  it('is disabled outside locks-paykit mode or when PUBKY_RUNTIME_LOCKS_URL is omitted', async () => {
    config.mode = 'transaction-service';
    const disabledMode = renderHook(() =>
      useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
    );
    await act(async () => {
      expect(await disabledMode.result.current.start()).toBe(false);
      expect(await disabledMode.result.current.unlock()).toBe(false);
    });
    disabledMode.unmount();

    config.mode = 'locks-paykit';
    config.locksUrl = null;
    const omittedLocks = renderHook(() =>
      useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
    );
    await act(async () => {
      expect(await omittedLocks.result.current.start()).toBe(false);
      expect(await omittedLocks.result.current.unlock()).toBe(false);
    });
    expect(CommerceController.beginMarketplaceLocksPayment).not.toHaveBeenCalled();
    expect(CommerceController.unlockMarketplaceLocksContent).not.toHaveBeenCalled();
  });

  it('starts the payment from a freshly-read projection and reloads the correlation', async () => {
    const freshPayment = { ...payment, revision: payment.revision + 3 };
    const freshOrder = { ...order, payment: freshPayment };
    vi.mocked(CommerceController.getMarketplaceOrder).mockResolvedValue(freshOrder as never);
    vi.mocked(CommerceController.beginMarketplaceLocksPayment).mockResolvedValue({
      ok: true,
      version: 1,
      commandId: crypto.randomUUID(),
      aggregateId: `payment:${payment.id}`,
      revision: freshPayment.revision + 1,
      eventIds: [],
      result: { kind: 'payment', verification: { state: 'pending', windowExpiresAt: null } },
    } as never);
    const onPaymentChanged = vi.fn();

    const { result } = renderHook(() =>
      useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged }),
    );

    await act(async () => {
      expect(await result.current.start()).toBe(true);
    });

    // expected_revision comes from the fresh read, not the possibly stale prop.
    expect(CommerceController.beginMarketplaceLocksPayment).toHaveBeenCalledWith({
      order: freshOrder,
      payment: freshPayment,
      digitalLock,
    });
    expect(onPaymentChanged).toHaveBeenCalled();
  });

  it('handles a revision conflict by refetching and asking the user to retry', async () => {
    vi.mocked(CommerceController.getMarketplaceOrder).mockResolvedValue({ ...order, payment } as never);
    vi.mocked(CommerceController.beginMarketplaceLocksPayment).mockResolvedValue({
      ok: false,
      error: { code: 'REVISION_CONFLICT', message: 'The payment revision is stale.', currentRevision: 9 },
    } as never);
    const onPaymentChanged = vi.fn();

    const { result } = renderHook(() =>
      useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged }),
    );

    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });

    expect(onPaymentChanged).toHaveBeenCalled();
    expect(result.current.error).toBeNull();
  });

  it('maps server and thrown sentinel failures to static copy', async () => {
    const sentinel = 'SENTINEL_SERVER_TEXT_locks_payment';
    const { toast } = await import('@/molecules/Toaster/toast');
    vi.mocked(CommerceController.getMarketplaceOrder).mockResolvedValue({ ...order, payment } as never);
    const { result } = renderHook(() =>
      useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
    );

    vi.mocked(CommerceController.beginMarketplaceLocksPayment).mockResolvedValueOnce({
      ok: false,
      error: { code: 'INVALID_STATE', message: sentinel },
    } as never);
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.error).toBeTypeOf('string');
    expect(result.current.error).not.toContain(sentinel);
    expect(JSON.stringify(vi.mocked(toast).mock.calls)).not.toContain(sentinel);

    vi.mocked(CommerceController.beginMarketplaceLocksPayment).mockRejectedValueOnce({
      name: 'AppError',
      code: 'INVALID_STATE',
      message: sentinel,
    });
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.error).toBeTypeOf('string');
    expect(result.current.error).not.toContain(sentinel);
  });

  it('shows the buyer copy for a refused submit and keeps the generic copy for anything else', async () => {
    vi.mocked(CommerceController.getMarketplaceOrder).mockResolvedValue({ ...order, payment } as never);
    const { result } = renderHook(() =>
      useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
    );
    const locksError = (code: ClientErrorCode, context: Record<string, unknown>) =>
      new AppError({
        category: ErrorCategory.Client,
        code,
        message: 'SENTINEL_SERVER_TEXT',
        service: ErrorService.Locks,
        operation: 'postLifecycle',
        context,
      });
    const rateLimited = new AppError({
      category: ErrorCategory.RateLimit,
      code: RateLimitErrorCode.RATE_LIMITED,
      message: 'SENTINEL_SERVER_TEXT',
      service: ErrorService.Locks,
      operation: 'postLifecycle',
      context: { statusCode: 429 },
    });

    vi.mocked(CommerceController.beginMarketplaceLocksPayment).mockRejectedValueOnce(
      locksError(ClientErrorCode.UNPROCESSABLE, { statusCode: 422, locksCode: 'reader_pubky_unresolvable' }),
    );
    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });
    expect(result.current.error).toBe(LOCKS_SUBMIT_REFUSAL_COPY.reader_pubky_unresolvable);

    vi.mocked(CommerceController.beginMarketplaceLocksPayment).mockRejectedValueOnce(rateLimited);
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.error).toBe(LOCKS_SUBMIT_RATE_LIMITED_COPY);

    vi.mocked(CommerceController.beginMarketplaceLocksPayment).mockRejectedValueOnce(
      locksError(ClientErrorCode.BAD_REQUEST, { statusCode: 400, locksCode: 'not_a_known_code' }),
    );
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.error).toBe('The payment request could not be created. Nothing was charged; you can retry.');
  });

  it('unlocks confirmed content and exposes the verified delivery', async () => {
    const confirmed = createPaymentFixture('confirmed');
    vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(makeCorrelation(true) as never);
    vi.mocked(CommerceController.unlockMarketplaceLocksContent).mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3, 4]),
      contentPath: 'downloads/premium.txt',
    });
    const blobs: Blob[] = [];
    const objectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      if (blob instanceof Blob) blobs.push(blob);
      return 'blob:mock-url';
    });

    const { result } = renderHook(() =>
      useMarketplaceLocksPayment({
        order: createOrderFixture('paid'),
        payment: confirmed,
        digitalLock,
        isBuyer: true,
        onPaymentChanged: vi.fn(),
      }),
    );

    await act(async () => {
      expect(await result.current.unlock()).toBe(true);
    });

    expect(CommerceController.unlockMarketplaceLocksContent).toHaveBeenCalledWith(confirmed.id);
    expect(result.current.delivery).toEqual({ objectUrl: 'blob:mock-url', fileName: 'premium.txt', byteSize: 4 });
    expect(blobs.map((blob) => blob.type)).toEqual(['application/octet-stream']);
    objectUrlSpy.mockRestore();
  });

  it('polls the Lock Server task after a pending submit, shows wallet setup, and never resubmits (pubky/locks#72)', async () => {
    vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(
      makeCorrelation(true, new Date(Date.now() + 60_000).toISOString()) as never,
    );
    vi.mocked(CommerceController.fetchMarketplaceLocksAdmission)
      .mockResolvedValueOnce({ kind: 'in_flight', readerWalletSetupNeeded: false, stalled: false })
      .mockResolvedValueOnce({ kind: 'in_flight', readerWalletSetupNeeded: true, stalled: false })
      .mockResolvedValue({ kind: 'failed', failure: 'reader_not_payable' });

    const { result, unmount } = renderHook(() =>
      useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
    );

    await waitFor(() =>
      expect(result.current.admission).toEqual({ kind: 'in_flight', readerWalletSetupNeeded: true, stalled: false }),
    );
    await waitFor(() => expect(result.current.admission).toEqual({ kind: 'failed', failure: 'reader_not_payable' }));
    const readsAtFailure = vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    // A terminal answer ends the task poll; the bundle is never submitted again.
    expect(vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mock.calls.length).toBe(readsAtFailure);
    expect(CommerceController.fetchMarketplaceLocksAdmission).toHaveBeenCalledWith(payment.id);
    expect(CommerceController.beginMarketplaceLocksPayment).not.toHaveBeenCalled();
    unmount();
  });

  it('does not read the Lock Server task before the correlation is registered', async () => {
    vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(makeCorrelation(false) as never);

    const { result } = renderHook(() =>
      useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
    );

    await waitFor(() => expect(result.current.correlation?.registered).toBe(false));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(CommerceController.fetchMarketplaceLocksAdmission).not.toHaveBeenCalled();
    expect(result.current.admission).toBeNull();
  });

  it('reads the Lock Server task once more when the marketplace marks the payment expired, then stops', async () => {
    const expired = createPaymentFixture('expired');
    vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(
      makeCorrelation(true, new Date(Date.now() + 60_000).toISOString()) as never,
    );
    vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mockResolvedValue({
      kind: 'expired',
      reason: 'proposal_expired',
    });

    const { result, unmount } = renderHook(() =>
      useMarketplaceLocksPayment({
        order: createOrderFixture('cancelled'),
        payment: expired,
        digitalLock,
        isBuyer: true,
        onPaymentChanged: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.admission).toEqual({ kind: 'expired', reason: 'proposal_expired' }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(CommerceController.fetchMarketplaceLocksAdmission).toHaveBeenCalledTimes(1);
    expect(CommerceController.fetchMarketplaceLocksAdmission).toHaveBeenCalledWith(expired.id);
    expect(CommerceController.beginMarketplaceLocksPayment).not.toHaveBeenCalled();
    unmount();
  });

  it.each(['confirmed', 'manual_review'] as const)(
    'does not read the Lock Server task for a %s payment',
    async (state) => {
      vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(makeCorrelation(true) as never);

      renderHook(() =>
        useMarketplaceLocksPayment({
          order: createOrderFixture('paid'),
          payment: createPaymentFixture(state),
          digitalLock,
          isBuyer: true,
          onPaymentChanged: vi.fn(),
        }),
      );

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(CommerceController.fetchMarketplaceLocksAdmission).not.toHaveBeenCalled();
    },
  );

  describe('slow admission responses', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('waits for an in-flight read before polling again and preserves the terminal result', async () => {
      vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(makeCorrelation(true));
      let resolveFirst!: (value: LocksAdmissionView) => void;
      const firstRead = new Promise<LocksAdmissionView>((resolve) => {
        resolveFirst = resolve;
      });
      vi.mocked(CommerceController.fetchMarketplaceLocksAdmission)
        .mockReturnValueOnce(firstRead)
        .mockResolvedValue({ kind: 'failed', failure: 'reader_not_payable' });
      const { result } = renderHook(() =>
        useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
      );
      await act(async () => {});
      await act(async () => vi.advanceTimersByTimeAsync(150));
      expect(CommerceController.fetchMarketplaceLocksAdmission).toHaveBeenCalledTimes(1);

      await act(async () => resolveFirst({ kind: 'in_flight', readerWalletSetupNeeded: true, stalled: false }));
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(result.current.admission).toEqual({ kind: 'failed', failure: 'reader_not_payable' });
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(result.current.admission).toEqual({ kind: 'failed', failure: 'reader_not_payable' });
      expect(CommerceController.fetchMarketplaceLocksAdmission).toHaveBeenCalledTimes(2);
      expect(CommerceController.beginMarketplaceLocksPayment).not.toHaveBeenCalled();
    });
  });

  describe('polling', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it.each([
      ['registered', true],
      ['unregistered', false],
    ] as const)(
      'never refreshes the orders on its own for a pending %s payment, in or past its window',
      async (_label, registered) => {
        const windowExpiresAt = Date.now() + 60 * 60_000;
        vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(
          makeCorrelation(registered, new Date(windowExpiresAt).toISOString()),
        );
        vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mockResolvedValue({
          kind: 'in_flight',
          readerWalletSetupNeeded: false,
          stalled: false,
        });
        const onPaymentChanged = vi.fn();
        const { result } = renderHook(() =>
          useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged }),
        );
        await act(async () => {});
        expect(result.current.correlation?.registered).toBe(registered);

        await act(async () => vi.advanceTimersByTimeAsync(1_000));
        // Within the service's live-task hold, after the window and its ten-minute grace.
        vi.setSystemTime(windowExpiresAt + 60_000 + 25 * 3_600_000);
        await act(async () => vi.advanceTimersByTimeAsync(1_000));
        expect(onPaymentChanged).not.toHaveBeenCalled();
      },
    );

    it('keeps reading admission through the post-window setup period without refreshing orders', async () => {
      const windowExpiresAt = Date.now() - 120_000;
      vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(
        makeCorrelation(true, new Date(windowExpiresAt).toISOString()),
      );
      vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mockResolvedValue({
        kind: 'in_flight',
        readerWalletSetupNeeded: false,
        stalled: false,
      });
      const onPaymentChanged = vi.fn();
      renderHook(() => useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged }));
      const reads = () => vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mock.calls.length;
      await act(async () => {});
      expect(reads()).toBe(1);

      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(reads()).toBe(2);
      expect(onPaymentChanged).not.toHaveBeenCalled();

      vi.setSystemTime(windowExpiresAt + 601_000);
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(reads()).toBe(2);
      expect(onPaymentChanged).not.toHaveBeenCalled();
    });

    it.each([
      ['not a date', 'not-a-date'],
      ['past the last supported date', new Date(8_640_000_000_000_000).toISOString()],
      ['a valid date years away', '9999-01-01T00:00:00.000Z'],
    ])('falls back to the fifteen minute bound when the saved window is %s', async (_label, windowExpiresAt) => {
      vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(
        makeCorrelation(true, windowExpiresAt),
      );
      vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mockResolvedValue({
        kind: 'in_flight',
        readerWalletSetupNeeded: false,
        stalled: false,
      });
      const onPaymentChanged = vi.fn();
      renderHook(() => useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged }));
      const reads = () => vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mock.calls.length;
      await act(async () => {});
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(reads()).toBe(2);

      vi.setSystemTime(Date.now() + 15 * 60_000 + 1_000);
      await act(async () => vi.advanceTimersByTimeAsync(50));
      const stopped = reads();
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(reads()).toBe(stopped);
      expect(onPaymentChanged).not.toHaveBeenCalled();
    });

    it('bounds explicitly resumed admission polling and allows another bounded resume', async () => {
      vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(
        makeCorrelation(true, new Date(Date.now() - 3_600_000).toISOString()),
      );
      vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mockResolvedValue({
        kind: 'in_flight',
        readerWalletSetupNeeded: false,
        stalled: true,
      });
      const onPaymentChanged = vi.fn();
      const { result } = renderHook(() =>
        useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged }),
      );
      const reads = () => vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mock.calls.length;
      await act(async () => {});
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      // Past the window the task is read once on mount, then the poll stops.
      expect(reads()).toBe(1);

      const resumedAt = Date.now();
      act(() => result.current.resumePolling());
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(reads()).toBe(3);

      // Check the deadline without replaying 18,000 intervening polling ticks.
      vi.setSystemTime(resumedAt + 15 * 60_000 - 50);
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(reads()).toBe(4);
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(reads()).toBe(4);

      act(() => result.current.resumePolling());
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(reads()).toBe(6);
      expect(onPaymentChanged).not.toHaveBeenCalled();
      expect(CommerceController.beginMarketplaceLocksPayment).not.toHaveBeenCalled();
    });

    it('keeps active Locks admission polling at 2s under the 5s default and honors lower or >10s overrides', async () => {
      const windowExpiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
      vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(
        makeCorrelation(true, windowExpiresAt),
      );
      vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mockResolvedValue({
        kind: 'in_flight',
        readerWalletSetupNeeded: false,
        stalled: false,
      });
      const reads = () => vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mock.calls.length;

      // Default 5s runtime poll interval still polls active Locks admission every 2s.
      config.pollIntervalMs = 5_000;
      const defaultHook = renderHook(() =>
        useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
      );
      await act(async () => {});
      expect(reads()).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(COMMERCE_ACTIVE_CHECKOUT_POLL_INTERVAL_MS - 1));
      expect(reads()).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(reads()).toBe(2);
      await act(async () => vi.advanceTimersByTimeAsync(COMMERCE_ACTIVE_CHECKOUT_POLL_INTERVAL_MS));
      expect(reads()).toBe(3);
      defaultHook.unmount();

      // Explicit lower override (< 2s) is honored directly.
      vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mockClear();
      config.pollIntervalMs = 750;
      const fasterHook = renderHook(() =>
        useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
      );
      await act(async () => {});
      expect(reads()).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(749));
      expect(reads()).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(reads()).toBe(2);
      fasterHook.unmount();

      // Explicit slow override (> 10s) stays unchanged.
      vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mockClear();
      config.pollIntervalMs = 15_000;
      const slowHook = renderHook(() =>
        useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
      );
      await act(async () => {});
      expect(reads()).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(14_999));
      expect(reads()).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(reads()).toBe(2);
      slowHook.unmount();
    });

    it('pauses admission polling while the tab is hidden and resumes when visible again', async () => {
      vi.mocked(CommerceController.getMarketplaceLocksCorrelation).mockResolvedValue(
        makeCorrelation(true, new Date(Date.now() + 60_000).toISOString()),
      );
      vi.mocked(CommerceController.fetchMarketplaceLocksAdmission).mockResolvedValue({
        kind: 'in_flight',
        readerWalletSetupNeeded: false,
        stalled: false,
      });
      const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      try {
        renderHook(() =>
          useMarketplaceLocksPayment({ order, payment, digitalLock, isBuyer: true, onPaymentChanged: vi.fn() }),
        );
        await act(async () => vi.advanceTimersByTimeAsync(250));
        expect(CommerceController.fetchMarketplaceLocksAdmission).not.toHaveBeenCalled();

        visibilitySpy.mockReturnValue('visible');
        await act(async () => {
          document.dispatchEvent(new Event('visibilitychange'));
        });
        expect(CommerceController.fetchMarketplaceLocksAdmission).toHaveBeenCalledTimes(1);
      } finally {
        visibilitySpy.mockRestore();
      }
    });
  });

  it('does not allocate or leak a blob URL when unlock resolves after unmount', async () => {
    let resolveUnlock!: (value: { bytes: Uint8Array; contentPath: string }) => void;
    vi.mocked(CommerceController.unlockMarketplaceLocksContent).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUnlock = resolve;
        }),
    );
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:leaked-if-created');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

    const { result, unmount } = renderHook(() =>
      useMarketplaceLocksPayment({
        order,
        payment: createPaymentFixture('confirmed', { adapter: 'locks' }),
        digitalLock,
        isBuyer: true,
        onPaymentChanged: vi.fn(),
      }),
    );

    let pendingUnlock: Promise<boolean> = Promise.resolve(false);
    act(() => {
      pendingUnlock = result.current.unlock();
    });
    unmount();

    await act(async () => {
      resolveUnlock({ bytes: new Uint8Array([1, 2, 3]), contentPath: 'ebook.pdf' });
      expect(await pendingUnlock).toBe(false);
    });
    expect(createObjectUrlSpy).not.toHaveBeenCalled();
    expect(revokeSpy).not.toHaveBeenCalled();
  });

  it('resets isUnlocking on payment switch mid-unlock, discards Payment A blob, and lets Payment B unlock cleanly', async () => {
    const paymentA = createPaymentFixture('confirmed', {
      id: '018f47d2-6a27-7c23-a49d-000000000111',
      adapter: 'locks',
    });
    const paymentB = createPaymentFixture('confirmed', {
      id: '018f47d2-6a27-7c23-a49d-000000000222',
      adapter: 'locks',
    });
    let resolveA!: (value: { bytes: Uint8Array; contentPath: string }) => void;
    vi.mocked(CommerceController.unlockMarketplaceLocksContent)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveA = resolve;
          }),
      )
      .mockResolvedValueOnce({ bytes: new Uint8Array([9, 8, 7]), contentPath: 'guide-b.pdf' });
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:guide-b');

    const { result, rerender } = renderHook(
      ({ activePayment }) =>
        useMarketplaceLocksPayment({
          order,
          payment: activePayment,
          digitalLock,
          isBuyer: true,
          onPaymentChanged: vi.fn(),
        }),
      { initialProps: { activePayment: paymentA } },
    );

    let pendingA: Promise<boolean> = Promise.resolve(false);
    act(() => {
      pendingA = result.current.unlock();
    });
    expect(result.current.isUnlocking).toBe(true);

    // Switch to Payment B while Payment A's unlock is still in flight.
    rerender({ activePayment: paymentB });
    expect(result.current.isUnlocking).toBe(false);
    expect(result.current.delivery).toBeNull();

    // Payment A resolves late: must not create a blob URL or overwrite Payment B's state.
    await act(async () => {
      resolveA({ bytes: new Uint8Array([1, 2, 3]), contentPath: 'guide-a.pdf' });
      expect(await pendingA).toBe(false);
    });
    expect(createObjectUrlSpy).not.toHaveBeenCalled();
    expect(result.current.isUnlocking).toBe(false);
    expect(result.current.delivery).toBeNull();

    // Payment B unlocks cleanly.
    await act(async () => {
      expect(await result.current.unlock()).toBe(true);
    });
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(result.current.delivery).toEqual({ objectUrl: 'blob:guide-b', fileName: 'guide-b.pdf', byteSize: 3 });
  });
});
