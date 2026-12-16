import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import type { MarketplacePublicListingAvailability } from '@/services/marketplace/marketplace';
import { useMarketplacePublicAvailability } from './useMarketplacePublicAvailability';

const SELLER = 'y'.repeat(52);
const config = vi.hoisted(() => ({ mode: 'transaction-service' as string }));

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return { ...actual, getCommerceAdapterMode: () => config.mode, getCommercePollIntervalMs: () => 60_000 };
});

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: { getPublicListingAvailability: vi.fn() },
}));

function availability(
  state: 'available' | 'reserved' | 'sold',
  variants?: { variantId: string; soldOut: boolean }[],
): MarketplacePublicListingAvailability {
  return {
    aggregateId: `listing:${SELLER}_item`,
    state,
    serverTime: '2026-10-13T07:45:00.000Z',
    ...(variants ? { variants } : {}),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('useMarketplacePublicAvailability', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    config.mode = 'transaction-service';
    vi.mocked(CommerceController.getPublicListingAvailability).mockResolvedValue(availability('reserved'));
  });

  it('reads the public stock state while enabled', async () => {
    const { result } = renderHook(() => useMarketplacePublicAvailability(SELLER, 'item', true));

    await waitFor(() =>
      expect(result.current).toEqual({
        stock: { state: 'reserved', madeToOrder: false, variants: [] },
        isPending: false,
      }),
    );
    expect(CommerceController.getPublicListingAvailability).toHaveBeenCalledWith(SELLER, 'item');
  });

  it('carries the per-size sold-out flags of a variant-tracked listing', async () => {
    vi.mocked(CommerceController.getPublicListingAvailability).mockResolvedValue(
      availability('available', [
        { variantId: 'size_s', soldOut: true },
        { variantId: 'size_m', soldOut: false },
      ]),
    );

    const { result } = renderHook(() => useMarketplacePublicAvailability(SELLER, 'item', true));

    await waitFor(() =>
      expect(result.current).toEqual({
        stock: {
          state: 'available',
          madeToOrder: false,
          variants: [
            { variantId: 'size_s', soldOut: true },
            { variantId: 'size_m', soldOut: false },
          ],
        },
        isPending: false,
      }),
    );
  });

  it('says when the listing is made to order, so its record count is not read as sold out', async () => {
    vi.mocked(CommerceController.getPublicListingAvailability).mockResolvedValue({
      aggregateId: `listing:${SELLER}_item`,
      state: 'available',
      serverTime: '2026-10-17T10:00:00.000Z',
      madeToOrder: true,
    });

    const { result } = renderHook(() => useMarketplacePublicAvailability(SELLER, 'item', true));

    await waitFor(() =>
      expect(result.current).toEqual({
        stock: { state: 'available', madeToOrder: true, variants: [] },
        isPending: false,
      }),
    );
  });

  it('reads nothing while disabled and is not pending', async () => {
    const { result } = renderHook(() => useMarketplacePublicAvailability(SELLER, 'item', false));

    await Promise.resolve();
    expect(result.current).toEqual({ stock: null, isPending: false });
    expect(CommerceController.getPublicListingAvailability).not.toHaveBeenCalled();
  });

  it('reads nothing outside a durable mode and is not pending', async () => {
    config.mode = 'sandbox';

    const { result } = renderHook(() => useMarketplacePublicAvailability(SELLER, 'item', true));

    await Promise.resolve();
    expect(result.current).toEqual({ stock: null, isPending: false });
    expect(CommerceController.getPublicListingAvailability).not.toHaveBeenCalled();
  });

  it('stays pending until a deferred initial read resolves as reserved, available, empty, or failed', async () => {
    const reservedRead = deferred<MarketplacePublicListingAvailability | null>();
    vi.mocked(CommerceController.getPublicListingAvailability).mockReturnValueOnce(reservedRead.promise);
    const reserved = renderHook(() => useMarketplacePublicAvailability(SELLER, 'item-reserved', true));
    expect(reserved.result.current).toEqual({ stock: null, isPending: true });
    await act(async () => {
      reservedRead.resolve(availability('reserved'));
      await reservedRead.promise;
    });
    expect(reserved.result.current).toEqual({
      stock: { state: 'reserved', madeToOrder: false, variants: [] },
      isPending: false,
    });

    const availableRead = deferred<MarketplacePublicListingAvailability | null>();
    vi.mocked(CommerceController.getPublicListingAvailability).mockReturnValueOnce(availableRead.promise);
    const available = renderHook(() => useMarketplacePublicAvailability(SELLER, 'item-available', true));
    expect(available.result.current).toEqual({ stock: null, isPending: true });
    await act(async () => {
      availableRead.resolve(availability('available'));
      await availableRead.promise;
    });
    expect(available.result.current).toEqual({
      stock: { state: 'available', madeToOrder: false, variants: [] },
      isPending: false,
    });

    const emptyRead = deferred<MarketplacePublicListingAvailability | null>();
    vi.mocked(CommerceController.getPublicListingAvailability).mockReturnValueOnce(emptyRead.promise);
    const unknown = renderHook(() => useMarketplacePublicAvailability(SELLER, 'item-empty', true));
    expect(unknown.result.current).toEqual({ stock: null, isPending: true });
    await act(async () => {
      emptyRead.resolve(null);
      await emptyRead.promise;
    });
    expect(unknown.result.current).toEqual({ stock: null, isPending: false });

    const failedRead = deferred<MarketplacePublicListingAvailability | null>();
    vi.mocked(CommerceController.getPublicListingAvailability).mockReturnValueOnce(failedRead.promise);
    const failed = renderHook(() => useMarketplacePublicAvailability(SELLER, 'item-failed', true));
    expect(failed.result.current).toEqual({ stock: null, isPending: true });
    await act(async () => {
      failedRead.reject(new Error('offline'));
      await Promise.resolve();
    });
    await waitFor(() => expect(failed.result.current).toEqual({ stock: null, isPending: false }));
  });

  it('drops the hold once the viewer has a session again and marks pending again on re-activation', async () => {
    const { result, rerender } = renderHook(
      ({ enabled }) => useMarketplacePublicAvailability(SELLER, 'item', enabled),
      {
        initialProps: { enabled: true },
      },
    );
    await waitFor(() =>
      expect(result.current).toEqual({
        stock: { state: 'reserved', madeToOrder: false, variants: [] },
        isPending: false,
      }),
    );

    rerender({ enabled: false });
    expect(result.current).toEqual({ stock: null, isPending: false });

    const reactivatedRead = deferred<MarketplacePublicListingAvailability | null>();
    vi.mocked(CommerceController.getPublicListingAvailability).mockReturnValueOnce(reactivatedRead.promise);
    rerender({ enabled: true });
    expect(result.current).toEqual({ stock: null, isPending: true });

    await act(async () => {
      reactivatedRead.resolve(availability('available'));
      await reactivatedRead.promise;
    });
    expect(result.current).toEqual({
      stock: { state: 'available', madeToOrder: false, variants: [] },
      isPending: false,
    });
  });

  it('re-reads on window focus so a lapsed hold clears without reverting to initial pending', async () => {
    const { result } = renderHook(() => useMarketplacePublicAvailability(SELLER, 'item', true));
    await waitFor(() =>
      expect(result.current).toEqual({
        stock: { state: 'reserved', madeToOrder: false, variants: [] },
        isPending: false,
      }),
    );
    const focusRead = deferred<MarketplacePublicListingAvailability | null>();
    vi.mocked(CommerceController.getPublicListingAvailability).mockReturnValueOnce(focusRead.promise);

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(result.current.isPending).toBe(false);

    await act(async () => {
      focusRead.resolve(availability('available'));
      await focusRead.promise;
    });
    await waitFor(() =>
      expect(result.current).toEqual({
        stock: { state: 'available', madeToOrder: false, variants: [] },
        isPending: false,
      }),
    );
  });

  it("does not show one listing's hold on another listing and becomes pending for the new listing", async () => {
    const { result, rerender } = renderHook(({ id }) => useMarketplacePublicAvailability(SELLER, id, true), {
      initialProps: { id: 'item' },
    });
    await waitFor(() =>
      expect(result.current).toEqual({
        stock: { state: 'reserved', madeToOrder: false, variants: [] },
        isPending: false,
      }),
    );
    vi.mocked(CommerceController.getPublicListingAvailability).mockReturnValue(new Promise(() => {}));

    rerender({ id: 'other' });

    expect(result.current).toEqual({ stock: null, isPending: true });
  });

  it('pauses availability polling while document is hidden', async () => {
    vi.useFakeTimers();
    const setVisibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      renderHook(() => useMarketplacePublicAvailability(SELLER, 'item', true));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.getPublicListingAvailability).toHaveBeenCalledTimes(1);

      setVisibility('hidden');
      await act(async () => vi.advanceTimersByTimeAsync(240_000));
      expect(CommerceController.getPublicListingAvailability).toHaveBeenCalledTimes(1);

      setVisibility('visible');
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.getPublicListingAvailability).toHaveBeenCalledTimes(2);
    } finally {
      setVisibility('visible');
      vi.useRealTimers();
    }
  });
});
