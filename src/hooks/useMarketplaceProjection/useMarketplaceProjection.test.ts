import { useEffect } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { Logger } from '@/libs/logger/logger';
import type { MarketplaceListingProjection } from '@/services/marketplace/marketplace';
import { marketplaceSessionRequired } from '@/services/marketplace/marketplace-approval-failure';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import {
  LISTING_SYNC_COOLDOWN_MS,
  MAX_LISTING_SYNC_ATTEMPTS,
  useMarketplaceProjection,
} from './useMarketplaceProjection';

const config = vi.hoisted(() => ({
  mode: 'sandbox' as string,
}));

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return { ...actual, getCommerceAdapterMode: () => config.mode, getCommercePollIntervalMs: () => 60_000 };
});

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getMarketplaceListingProjection: vi.fn(),
    syncListingRegistration: vi.fn(),
    cacheMarketplaceListingProjection: vi.fn(),
  },
}));

describe('useMarketplaceProjection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    config.mode = 'sandbox';
    useAuthStore.setState({ currentUserPubky: null, isLoggingOut: false, isRestoringSession: false });
    useCommerceStore.setState({ marketplaceSession: null, isRestoringMarketplaceSession: false });
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue({
      aggregateId: 'listing:seller_item',
      sellerPubky: 'y'.repeat(52),
      listingId: 'item',
      listingRevision: 1,
      contentHash: 'c'.repeat(64),
      serverRevision: 2,
      state: 'available',
      availableQuantity: 1,
      reservedQuantity: 0,
      unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
      saleFormat: 'auction',
      fulfillmentMethods: ['shipping'],
      auction: {
        startsAt: '2026-08-19T20:00:00.000Z',
        endsAt: '2026-08-29T20:00:00.000Z',
        minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
        currentPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
        leaderPubky: null,
        bidCount: 0,
      },
    });
  });

  afterEach(() => {
    useAuthStore.setState({ currentUserPubky: null, isLoggingOut: false, isRestoringSession: false });
    useCommerceStore.setState({ marketplaceSession: null, isRestoringMarketplaceSession: false });
  });

  it('exposes the authoritative sandbox listing projection', async () => {
    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalled();
    expect(result.current.projection).toMatchObject({
      serverRevision: 2,
      auction: { currentPrice: { amountMinor: 4_500 }, bidCount: 0 },
    });
    expect(result.current.error).toBeNull();
  });

  it('loads the projection in transaction-service mode — the revision source for every command', async () => {
    config.mode = 'transaction-service';
    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalled();
    expect(result.current.projection).toMatchObject({ serverRevision: 2 });
  });

  it('caches zero available quantity so listing consumers render sold out', async () => {
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValueOnce({
      aggregateId: `listing:${'y'.repeat(52)}_item`,
      sellerPubky: 'y'.repeat(52),
      listingId: 'item',
      listingRevision: 1,
      contentHash: 'c'.repeat(64),
      serverRevision: 3,
      state: 'sold',
      availableQuantity: 0,
      reservedQuantity: 0,
      unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
      saleFormat: 'fixed_price',
      fulfillmentMethods: ['shipping'],
      auction: null,
    });

    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(CommerceController.cacheMarketplaceListingProjection).toHaveBeenCalledWith(
      expect.objectContaining({ available_quantity: 0, state: 'sold' }),
    );
  });

  it('heals an unregistered listing with one service-side sync, then re-reads', async () => {
    config.mode = 'transaction-service';
    const registered = {
      aggregateId: `listing:${'y'.repeat(52)}_item`,
      listingRevision: 1,
      contentHash: 'c'.repeat(64),
      serverRevision: 1,
    };
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(registered as never);
    vi.mocked(CommerceController.syncListingRegistration).mockResolvedValue({ ok: true, revision: 1 } as never);

    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(1);
    expect(CommerceController.syncListingRegistration).toHaveBeenCalledWith('y'.repeat(52), 'item');
    expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(2);
    expect(result.current.projection).toMatchObject({ serverRevision: 1 });
    expect(result.current.error).toBeNull();
  });

  it('says the listing is not available right now, and logs the refusal code, when the sync is refused', async () => {
    const warn = vi.spyOn(Logger, 'warn');
    config.mode = 'transaction-service';
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(null);
    vi.mocked(CommerceController.syncListingRegistration).mockResolvedValue({
      ok: false,
      error: { code: 'NOT_FOUND', message: "The seller's homeserver has no such listing record." },
    } as never);

    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(1);
    expect(result.current.projection).toBeNull();
    expect(result.current.error).toBe("This listing isn't available for checkout right now.");
    expect(result.current.listingRemoved).toBe(false);
    expect(warn).toHaveBeenCalledWith('Listing sync was refused', { code: 'NOT_FOUND', listingId: 'item' });
  });

  it('logs a sync that throws and keeps the not-available copy', async () => {
    const warn = vi.spyOn(Logger, 'warn');
    const failure = new Error('network down');
    config.mode = 'transaction-service';
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(null);
    vi.mocked(CommerceController.syncListingRegistration).mockRejectedValue(failure);

    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.error).toBe("This listing isn't available for checkout right now.");
    expect(result.current.listingRemoved).toBe(false);
    expect(warn).toHaveBeenCalledWith('Listing sync failed', { error: failure, listingId: 'item' });
  });

  it('says the listing was removed when the sync reports the seller deleted it', async () => {
    config.mode = 'transaction-service';
    const aggregateId = `listing:${'y'.repeat(52)}_item`;
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(null);
    vi.mocked(CommerceController.syncListingRegistration).mockResolvedValue({
      ok: true,
      version: 1,
      commandId: '018f47d2-6a27-7c23-a62f-000000000750',
      aggregateId,
      revision: 2,
      eventIds: [],
      result: { kind: 'listing_deleted', listing: { aggregateId, serverRevision: 2 } },
    } as never);

    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(1);
    expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1);
    expect(result.current.projection).toBeNull();
    expect(result.current.error).toBe('This listing was removed.');
    expect(result.current.listingRemoved).toBe(true);
  });

  it('never attempts a sync in sandbox mode', async () => {
    config.mode = 'sandbox';
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(null);

    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(CommerceController.syncListingRegistration).not.toHaveBeenCalled();
    expect(result.current.error).toBe("This listing isn't available for checkout right now.");
  });

  it('surfaces the durable session requirement instead of a generic failure', async () => {
    config.mode = 'transaction-service';
    const sessionError = Object.assign(new Error('A marketplace session is required.'), { name: 'AppError' });
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockRejectedValue(sessionError);

    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.error).toBe('A marketplace session is required.');
  });

  it('ignores a late projection after switching listings and refetches the new key on focus', async () => {
    config.mode = 'transaction-service';
    let resolveFirst: ((value: never) => void) | undefined;
    const first = new Promise<never>((resolve) => {
      resolveFirst = resolve;
    });
    let resolveSecond: ((value: never) => void) | undefined;
    const secondPending = new Promise<never>((resolve) => {
      resolveSecond = resolve;
    });
    const second = {
      aggregateId: 'listing:seller_second',
      listingId: 'second',
      serverRevision: 7,
    };
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(secondPending)
      .mockResolvedValue(second as never);

    const { result, rerender } = renderHook(({ listingId }) => useMarketplaceProjection('y'.repeat(52), listingId), {
      initialProps: { listingId: 'first' },
    });
    rerender({ listingId: 'second' });

    await waitFor(() => expect(result.current.isLoading).toBe(true));
    resolveSecond?.(second as never);
    await waitFor(() => expect(result.current.projection).toMatchObject({ listingId: 'second' }));
    expect(result.current.isLoading).toBe(false);
    resolveFirst?.({ aggregateId: 'listing:seller_first', listingId: 'first' } as never);
    await Promise.resolve();
    expect(result.current.projection).toMatchObject({ listingId: 'second' });

    window.dispatchEvent(new Event('focus'));
    await waitFor(() =>
      expect(CommerceController.getMarketplaceListingProjection).toHaveBeenLastCalledWith('y'.repeat(52), 'second'),
    );
  });

  it('loads nothing in modes without a transaction backend', async () => {
    config.mode = 'unavailable';
    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(CommerceController.getMarketplaceListingProjection).not.toHaveBeenCalled();
  });

  it('bounds immediate listing.sync retries during cooldown and heals once the cooldown elapses', async () => {
    vi.useFakeTimers();
    vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    try {
      config.mode = 'locks-paykit';
      const seller = 'y'.repeat(52);
      const healed = {
        aggregateId: `listing:${seller}_unregistered`,
        sellerPubky: seller,
        listingId: 'unregistered',
        listingRevision: 1,
        contentHash: 'c'.repeat(64),
        serverRevision: 1,
        state: 'available',
        availableQuantity: 1,
        reservedQuantity: 0,
        unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
        saleFormat: 'fixed_price',
        fulfillmentMethods: ['shipping'],
        auction: null,
      };
      vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(null);
      vi.mocked(CommerceController.syncListingRegistration).mockResolvedValue({
        ok: false,
        error: { code: 'NOT_FOUND', message: 'missing' },
      } as never);

      const { result } = renderHook(() => useMarketplaceProjection(seller, 'unregistered'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(1);

      // Second poll exhausts the initial immediate burst and enters cooldown.
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(MAX_LISTING_SYNC_ATTEMPTS);

      // Subsequent ticks and focus events during the cooldown window do NOT spam listing.sync.
      window.dispatchEvent(new Event('focus'));
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(MAX_LISTING_SYNC_ATTEMPTS);

      // Service recovers; once LISTING_SYNC_COOLDOWN_MS elapses, the next poll runs a sync and heals the projection.
      vi.mocked(CommerceController.syncListingRegistration).mockResolvedValueOnce({ ok: true, revision: 1 } as never);
      vi.mocked(CommerceController.getMarketplaceListingProjection)
        .mockResolvedValueOnce(null)
        .mockResolvedValue(healed as never);

      await act(async () => vi.advanceTimersByTimeAsync(LISTING_SYNC_COOLDOWN_MS));
      expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(MAX_LISTING_SYNC_ATTEMPTS + 1);
      expect(result.current.projection).toMatchObject({ listingId: 'unregistered', serverRevision: 1 });
      expect(result.current.error).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops polling once listing.sync reports the listing was deleted', async () => {
    vi.useFakeTimers();
    try {
      config.mode = 'locks-paykit';
      const aggregateId = `listing:${'y'.repeat(52)}_deleted`;
      vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue(null);
      vi.mocked(CommerceController.syncListingRegistration).mockResolvedValue({
        ok: true,
        version: 1,
        commandId: '018f47d2-6a27-7c23-a62f-000000000751',
        aggregateId,
        revision: 2,
        eventIds: [],
        result: { kind: 'listing_deleted', listing: { aggregateId, serverRevision: 2 } },
      } as never);

      renderHook(() => useMarketplaceProjection('y'.repeat(52), 'deleted'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1);
      expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(1);

      await act(async () => vi.advanceTimersByTimeAsync(300_000));
      window.dispatchEvent(new Event('focus'));
      await act(async () => vi.advanceTimersByTimeAsync(0));

      expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1);
      expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('restarts interval and focus polling after listing_deleted when manual refresh recovers a live projection', async () => {
    vi.useFakeTimers();
    try {
      config.mode = 'locks-paykit';
      const seller = 'y'.repeat(52);
      const aggregateId = `listing:${seller}_recreated`;
      vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValueOnce(null);
      vi.mocked(CommerceController.syncListingRegistration).mockResolvedValueOnce({
        ok: true,
        version: 1,
        commandId: '018f47d2-6a27-7c23-a62f-000000000752',
        aggregateId,
        revision: 2,
        eventIds: [],
        result: { kind: 'listing_deleted', listing: { aggregateId, serverRevision: 2 } },
      } as never);

      const { result } = renderHook(() => useMarketplaceProjection(seller, 'recreated'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(result.current.listingRemoved).toBe(true);
      expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1);

      // Polling is stopped while removed.
      await act(async () => vi.advanceTimersByTimeAsync(180_000));
      expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1);

      // Listing recovers and user triggers manual refresh().
      vi.mocked(CommerceController.getMarketplaceListingProjection).mockResolvedValue({
        aggregateId,
        sellerPubky: seller,
        listingId: 'recreated',
        listingRevision: 2,
        contentHash: 'd'.repeat(64),
        serverRevision: 3,
        state: 'available',
        availableQuantity: 1,
        reservedQuantity: 0,
        unitPrice: { amountMinor: 5_000, currency: 'USD', exponent: 2 },
        saleFormat: 'fixed_price',
        fulfillmentMethods: ['shipping'],
        auction: null,
      });

      act(() => result.current.refresh());
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(result.current.listingRemoved).toBe(false);
      expect(result.current.projection).toMatchObject({ serverRevision: 3 });
      expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(2);

      // Interval polling and focus polling both resumed cleanly.
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(3);

      window.dispatchEvent(new Event('focus'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a late projection or sync settling after unmount without caching it', async () => {
    config.mode = 'transaction-service';
    const seller = 'y'.repeat(52);
    const validAggregateId = `listing:${seller}_item`;
    const validProjection = {
      aggregateId: validAggregateId,
      sellerPubky: seller,
      listingId: 'item',
      listingRevision: 1,
      contentHash: 'c'.repeat(64),
      serverRevision: 2,
      state: 'available',
      availableQuantity: 1,
      reservedQuantity: 0,
      unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
      saleFormat: 'fixed_price',
      fulfillmentMethods: ['shipping'],
      auction: null,
    };
    let resolveGet: ((value: never) => void) | undefined;
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockImplementationOnce(
      () =>
        new Promise<never>((resolve) => {
          resolveGet = resolve;
        }),
    );

    const first = renderHook(() => useMarketplaceProjection(seller, 'item'));
    await waitFor(() => expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1));

    first.unmount();
    resolveGet?.(validProjection as never);
    await Promise.resolve();
    await Promise.resolve();
    expect(CommerceController.cacheMarketplaceListingProjection).not.toHaveBeenCalled();

    // Also verify a late listing.sync settling after unmount triggers no follow-up GET or Dexie cache write.
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockReset();
    let resolveSync: ((value: never) => void) | undefined;
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(validProjection as never);
    vi.mocked(CommerceController.syncListingRegistration).mockImplementationOnce(
      () =>
        new Promise<never>((resolve) => {
          resolveSync = resolve;
        }),
    );

    const second = renderHook(() => useMarketplaceProjection(seller, 'item'));
    await waitFor(() => expect(CommerceController.syncListingRegistration).toHaveBeenCalledTimes(1));

    second.unmount();
    resolveSync?.({ ok: true, revision: 1 } as never);
    await Promise.resolve();
    await Promise.resolve();

    expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1);
    expect(CommerceController.cacheMarketplaceListingProjection).not.toHaveBeenCalled();
  });

  it('synchronously masks prior account projection and private viewerBid on account A -> B render before effects flush', async () => {
    config.mode = 'transaction-service';
    const seller = 'y'.repeat(52);
    const buyerA = 'a'.repeat(52);
    const buyerB = 'b'.repeat(52);
    useAuthStore.setState({ currentUserPubky: buyerA, isLoggingOut: false });
    const projectionWithPrivateBid: MarketplaceListingProjection = {
      aggregateId: `listing:${seller}_auction-a`,
      sellerPubky: seller,
      listingId: 'auction-a',
      listingRevision: 1,
      contentHash: 'c'.repeat(64),
      serverRevision: 10,
      state: 'available',
      availableQuantity: 1,
      reservedQuantity: 0,
      unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
      saleFormat: 'auction',
      fulfillmentMethods: ['shipping'],
      auction: {
        startsAt: '2026-08-19T20:00:00.000Z',
        endsAt: '2026-08-29T20:00:00.000Z',
        minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
        currentPrice: { amountMinor: 5_000, currency: 'USD', exponent: 2 },
        leaderPubky: buyerA,
        bidCount: 2,
      },
      viewerBid: {
        maximumAmount: { amountMinor: 9_900, currency: 'USD', exponent: 2 },
        minimumNextBid: { amountMinor: 5_500, currency: 'USD', exponent: 2 },
      },
    };
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockResolvedValueOnce(projectionWithPrivateBid)
      .mockImplementation(() => new Promise(() => {}));

    const observed: Array<{
      user: string | null;
      beforeEffects: boolean;
      projection: MarketplaceListingProjection | null;
      isLoading: boolean;
      error: string | null;
      needsSession: boolean;
      listingRemoved: boolean;
    }> = [];
    let effectsFlushed = false;

    const { result } = renderHook(() => {
      const user = useAuthStore((state) => state.currentUserPubky);
      const value = useMarketplaceProjection(seller, 'auction-a');
      observed.push({
        user,
        beforeEffects: !effectsFlushed,
        projection: value.projection,
        isLoading: value.isLoading,
        error: value.error,
        needsSession: value.needsSession,
        listingRemoved: value.listingRemoved,
      });
      useEffect(() => {
        effectsFlushed = true;
      });
      return value;
    });

    await waitFor(() => expect(result.current.projection?.viewerBid?.maximumAmount.amountMinor).toBe(9_900));

    observed.length = 0;
    effectsFlushed = false;
    act(() => {
      useAuthStore.setState({ currentUserPubky: buyerB });
    });

    expect(observed.length).toBeGreaterThanOrEqual(1);
    expect(observed[0]).toMatchObject({
      user: buyerB,
      beforeEffects: true,
      projection: null,
      isLoading: true,
      error: null,
      needsSession: false,
      listingRemoved: false,
    });
    expect(observed.every((snapshot) => snapshot.projection === null)).toBe(true);
  });

  it('synchronously masks prior listing projection, private viewerBid, and scope flags on listing A -> B render before effects flush', async () => {
    config.mode = 'transaction-service';
    const seller = 'y'.repeat(52);
    const buyerA = 'a'.repeat(52);
    useAuthStore.setState({ currentUserPubky: buyerA, isLoggingOut: false });
    const projectionA: MarketplaceListingProjection = {
      aggregateId: `listing:${seller}_listing-a`,
      sellerPubky: seller,
      listingId: 'listing-a',
      listingRevision: 1,
      contentHash: 'c'.repeat(64),
      serverRevision: 11,
      state: 'available',
      availableQuantity: 1,
      reservedQuantity: 0,
      unitPrice: { amountMinor: 7_500, currency: 'USD', exponent: 2 },
      saleFormat: 'auction',
      fulfillmentMethods: ['shipping'],
      auction: {
        startsAt: '2026-08-19T20:00:00.000Z',
        endsAt: '2026-08-29T20:00:00.000Z',
        minimumIncrement: { amountMinor: 500, currency: 'USD', exponent: 2 },
        currentPrice: { amountMinor: 8_000, currency: 'USD', exponent: 2 },
        leaderPubky: buyerA,
        bidCount: 3,
      },
      viewerBid: {
        maximumAmount: { amountMinor: 12_500, currency: 'USD', exponent: 2 },
        minimumNextBid: { amountMinor: 8_500, currency: 'USD', exponent: 2 },
      },
    };
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockResolvedValueOnce(projectionA)
      .mockImplementation(() => new Promise(() => {}));

    const observed: Array<{
      listingId: string;
      beforeEffects: boolean;
      projection: MarketplaceListingProjection | null;
      isLoading: boolean;
      error: string | null;
      needsSession: boolean;
      listingRemoved: boolean;
    }> = [];
    let effectsFlushed = false;

    const { result, rerender } = renderHook(
      ({ sellerPubky, listingId }) => {
        const value = useMarketplaceProjection(sellerPubky, listingId);
        observed.push({
          listingId: `${sellerPubky}:${listingId}`,
          beforeEffects: !effectsFlushed,
          projection: value.projection,
          isLoading: value.isLoading,
          error: value.error,
          needsSession: value.needsSession,
          listingRemoved: value.listingRemoved,
        });
        useEffect(() => {
          effectsFlushed = true;
        });
        return value;
      },
      { initialProps: { sellerPubky: seller, listingId: 'listing-a' } },
    );

    await waitFor(() => expect(result.current.projection?.viewerBid?.maximumAmount.amountMinor).toBe(12_500));

    observed.length = 0;
    effectsFlushed = false;
    rerender({ sellerPubky: seller, listingId: 'listing-b' });

    expect(observed.length).toBeGreaterThanOrEqual(1);
    expect(observed[0]).toMatchObject({
      listingId: `${seller}:listing-b`,
      beforeEffects: true,
      projection: null,
      isLoading: true,
      error: null,
      needsSession: false,
      listingRemoved: false,
    });
    expect(observed.every((snapshot) => snapshot.projection === null)).toBe(true);

    // Also verify sellerPubky change masks prior projection synchronously before effects flush.
    const otherSeller = 'z'.repeat(52);
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockReset();
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockResolvedValueOnce(projectionA)
      .mockImplementation(() => new Promise(() => {}));
    rerender({ sellerPubky: seller, listingId: 'listing-a' });
    await waitFor(() => expect(result.current.projection?.viewerBid?.maximumAmount.amountMinor).toBe(12_500));

    observed.length = 0;
    effectsFlushed = false;
    rerender({ sellerPubky: otherSeller, listingId: 'listing-a' });
    expect(observed[0]).toMatchObject({
      listingId: `${otherSeller}:listing-a`,
      beforeEffects: true,
      projection: null,
      isLoading: true,
    });

    // Also verify scope-specific error, listingRemoved, and needsSession flags mask synchronously before effects flush.
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockReset();
    const removedAggregateId = `listing:${seller}_removed-a`;
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockResolvedValueOnce(null)
      .mockImplementation(() => new Promise(() => {}));
    vi.mocked(CommerceController.syncListingRegistration).mockResolvedValueOnce({
      ok: true,
      version: 1,
      commandId: '018f47d2-6a27-7c23-a62f-000000000753',
      aggregateId: removedAggregateId,
      revision: 2,
      eventIds: [],
      result: { kind: 'listing_deleted', listing: { aggregateId: removedAggregateId, serverRevision: 2 } },
    } as never);

    rerender({ sellerPubky: seller, listingId: 'removed-a' });
    await waitFor(() => expect(result.current.listingRemoved).toBe(true));
    expect(result.current.error).toBe('This listing was removed.');

    observed.length = 0;
    effectsFlushed = false;
    rerender({ sellerPubky: seller, listingId: 'live-b' });

    expect(observed.length).toBeGreaterThanOrEqual(1);
    expect(observed[0]).toMatchObject({
      listingId: `${seller}:live-b`,
      beforeEffects: true,
      projection: null,
      isLoading: true,
      error: null,
      needsSession: false,
      listingRemoved: false,
    });

    vi.mocked(CommerceController.getMarketplaceListingProjection).mockReset();
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockImplementation(() => new Promise(() => {}));

    rerender({ sellerPubky: seller, listingId: 'needs-session-a' });
    await waitFor(() => expect(result.current.needsSession).toBe(true));

    observed.length = 0;
    effectsFlushed = false;
    rerender({ sellerPubky: seller, listingId: 'after-needs-session-b' });
    expect(observed[0]).toMatchObject({
      listingId: `${seller}:after-needs-session-b`,
      beforeEffects: true,
      projection: null,
      isLoading: true,
      error: null,
      needsSession: false,
      listingRemoved: false,
    });

    // Also verify marketplaceSession and adapterMode changes mask prior projection synchronously before effects flush.
    vi.mocked(CommerceController.getMarketplaceListingProjection).mockReset();
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockResolvedValueOnce(projectionA)
      .mockImplementation(() => new Promise(() => {}));

    rerender({ sellerPubky: seller, listingId: 'listing-a' });
    await waitFor(() => expect(result.current.projection?.viewerBid?.maximumAmount.amountMinor).toBe(12_500));

    observed.length = 0;
    effectsFlushed = false;
    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: buyerA,
          capabilities: 'rw',
          expiresAt: '2099-01-01T00:00:00.000Z',
          issuedAt: '2026-08-19T20:00:00.000Z',
        },
      });
    });
    expect(observed[0]).toMatchObject({
      beforeEffects: true,
      projection: null,
      isLoading: true,
    });

    vi.mocked(CommerceController.getMarketplaceListingProjection).mockReset();
    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockResolvedValueOnce(projectionA)
      .mockImplementation(() => new Promise(() => {}));
    rerender({ sellerPubky: seller, listingId: 'listing-a-mode' });
    await waitFor(() => expect(result.current.projection?.viewerBid?.maximumAmount.amountMinor).toBe(12_500));

    observed.length = 0;
    effectsFlushed = false;
    config.mode = 'sandbox';
    rerender({ sellerPubky: seller, listingId: 'listing-a-mode' });
    expect(observed[0]).toMatchObject({
      beforeEffects: true,
      projection: null,
      isLoading: true,
    });
  });

  it('waits while account or marketplace session restoration is in flight before polling', async () => {
    config.mode = 'transaction-service';
    useAuthStore.setState({ isRestoringSession: true });

    const { result } = renderHook(() => useMarketplaceProjection('y'.repeat(52), 'item'));

    expect(result.current.isLoading).toBe(true);
    expect(result.current.needsSession).toBe(false);
    expect(CommerceController.getMarketplaceListingProjection).not.toHaveBeenCalled();

    act(() => {
      useAuthStore.setState({ isRestoringSession: false });
      useCommerceStore.setState({ isRestoringMarketplaceSession: true });
    });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.needsSession).toBe(false);
    expect(CommerceController.getMarketplaceListingProjection).not.toHaveBeenCalled();

    act(() => {
      useCommerceStore.setState({ isRestoringMarketplaceSession: false });
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1);
    expect(result.current.projection).toMatchObject({ serverRevision: 2 });
  });

  it('ignores a deferred account-A projection resolving after switching to account B', async () => {
    const seller = 'y'.repeat(52);
    const accountA = 'a'.repeat(52);
    const accountB = 'b'.repeat(52);
    useAuthStore.setState({ currentUserPubky: accountA });

    let resolveA!: (value: MarketplaceListingProjection) => void;
    let resolveB!: (value: MarketplaceListingProjection) => void;
    const projectionA: MarketplaceListingProjection = {
      aggregateId: `listing:${seller}_item`,
      sellerPubky: seller,
      listingId: 'item',
      listingRevision: 1,
      contentHash: 'c'.repeat(64),
      serverRevision: 10,
      state: 'available',
      availableQuantity: 1,
      reservedQuantity: 0,
      unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
      saleFormat: 'fixed_price',
      fulfillmentMethods: ['shipping'],
      auction: null,
      viewerBid: {
        maximumAmount: { amountMinor: 9_900, currency: 'USD', exponent: 2 },
        minimumNextBid: { amountMinor: 10_400, currency: 'USD', exponent: 2 },
        isLeading: true,
      },
    };
    const projectionB: MarketplaceListingProjection = {
      ...projectionA,
      serverRevision: 20,
      viewerBid: undefined,
    };

    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveA = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveB = resolve;
          }),
      );

    const { result } = renderHook(() => useMarketplaceProjection(seller, 'item'));
    await waitFor(() => expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1));

    act(() => {
      useAuthStore.setState({ currentUserPubky: accountB });
    });
    await waitFor(() => expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(2));

    // Account A's late response arrives while account B is active and still loading.
    await act(async () => {
      resolveA(projectionA);
      await Promise.resolve();
    });
    expect(result.current.projection).toBeNull();
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      resolveB(projectionB);
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.projection).toEqual(projectionB);
  });

  it('transitions synchronously to loading and clears needsSession when refresh() runs after a session-required error', async () => {
    config.mode = 'transaction-service';
    const seller = 'y'.repeat(52);
    let resolveRefreshed!: (value: MarketplaceListingProjection) => void;
    const refreshedProjection: MarketplaceListingProjection = {
      aggregateId: `listing:${seller}_item`,
      sellerPubky: seller,
      listingId: 'item',
      listingRevision: 1,
      contentHash: 'c'.repeat(64),
      serverRevision: 12,
      state: 'reserved',
      availableQuantity: 0,
      reservedQuantity: 1,
      unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
      saleFormat: 'fixed_price',
      fulfillmentMethods: ['shipping'],
      auction: null,
    };

    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveRefreshed = resolve;
          }),
      );

    const { result } = renderHook(() => useMarketplaceProjection(seller, 'item'));
    await waitFor(() => expect(result.current.needsSession).toBe(true));
    expect(result.current.isLoading).toBe(false);

    act(() => {
      result.current.refresh();
    });

    expect(result.current.isLoading).toBe(true);
    expect(result.current.needsSession).toBe(false);
    expect(result.current.projection).toBeNull();
    expect(result.current.error).toBeNull();

    await act(async () => {
      resolveRefreshed(refreshedProjection);
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.projection).toEqual(refreshedProjection);
    expect(result.current.needsSession).toBe(false);
  });

  it('reuses the session-change reload instead of starting a third read when refresh() runs right after a marketplaceSession store write', async () => {
    config.mode = 'transaction-service';
    const seller = 'y'.repeat(52);
    const buyer = 'b'.repeat(52);
    useAuthStore.setState({ currentUserPubky: buyer, isLoggingOut: false, isRestoringSession: false });

    let resolveAuthenticatedRead!: (value: MarketplaceListingProjection) => void;
    const availableProjection: MarketplaceListingProjection = {
      aggregateId: `listing:${seller}_item`,
      sellerPubky: seller,
      listingId: 'item',
      listingRevision: 1,
      contentHash: 'c'.repeat(64),
      serverRevision: 14,
      state: 'available',
      availableQuantity: 1,
      reservedQuantity: 0,
      unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
      saleFormat: 'fixed_price',
      fulfillmentMethods: ['shipping'],
      auction: null,
    };

    vi.mocked(CommerceController.getMarketplaceListingProjection)
      .mockRejectedValueOnce(marketplaceSessionRequired('A marketplace session is required.', 'getListing'))
      .mockImplementationOnce(
        () =>
          new Promise<MarketplaceListingProjection>((resolve) => {
            resolveAuthenticatedRead = resolve;
          }),
      );

    const { result } = renderHook(() => useMarketplaceProjection(seller, 'item'));
    await waitFor(() => expect(result.current.needsSession).toBe(true));
    expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(1);

    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: buyer,
          capabilities: 'rw',
          expiresAt: '2099-01-01T00:00:00.000Z',
          issuedAt: '2026-08-19T20:00:00.000Z',
        },
      });
      result.current.refresh();
    });

    await waitFor(() => expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveAuthenticatedRead(availableProjection);
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.projection).toEqual(availableProjection);
    expect(CommerceController.getMarketplaceListingProjection).toHaveBeenCalledTimes(2);
  });
});
