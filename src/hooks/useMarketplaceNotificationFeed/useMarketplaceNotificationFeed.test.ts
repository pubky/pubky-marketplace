import { useEffect } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_EPOCH_KEY, bumpAuthEpoch } from '@/controllers/auth/auth-epoch';
import { endAuthScope } from '@/controllers/auth/auth-scope';
import { CommerceController } from '@/controllers/commerce/commerce';
import type { MarketplaceFeedNotification } from '@/pipes/marketplaceNotification/marketplaceNotification.types';
import { useMarketplaceNotificationFeed } from './useMarketplaceNotificationFeed';

const OWNER = 'y'.repeat(52);
const OTHER_OWNER = 'z'.repeat(52);

const config = vi.hoisted(() => ({
  mode: 'sandbox' as string,
  currentUserPubky: 'y'.repeat(52) as string | null,
  isLoggingOut: false,
  marketplaceSession: null as { pubky: string; issuedAt: string } | null,
}));

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return { ...actual, getCommercePollIntervalMs: () => 60_000, getCommerceAdapterMode: () => config.mode };
});

vi.mock('@/stores/auth/auth.store', () => {
  const getState = () => ({ currentUserPubky: config.currentUserPubky, isLoggingOut: config.isLoggingOut });
  return {
    useAuthStore: Object.assign(
      (selector: (state: { currentUserPubky: string | null; isLoggingOut: boolean }) => unknown) =>
        selector(getState()),
      { getState },
    ),
  };
});

vi.mock('@/stores/commerce/commerce.store', () => {
  const getState = () => ({ marketplaceSession: config.marketplaceSession });
  return {
    useCommerceStore: Object.assign(
      (selector: (state: { marketplaceSession: { pubky: string; issuedAt: string } | null }) => unknown) =>
        selector(getState()),
      { getState },
    ),
  };
});

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getMarketplaceFeedNotifications: vi.fn(),
    markAllMarketplaceNotificationsRead: vi.fn(),
  },
}));

function feedItem(overrides: Partial<MarketplaceFeedNotification> = {}): MarketplaceFeedNotification {
  return {
    id: 'marketplace:018f47d2-6a27-7c23-a62f-000000000001',
    source: 'marketplace',
    type: 'offer_received',
    actorPubky: 'b'.repeat(52),
    aggregateId: 'offer:018f47d2-6a27-7c23-a62f-000000000002',
    timestamp: Date.parse('2026-08-19T12:00:00.000Z'),
    isUnread: true,
    href: '/marketplace/offers',
    ...overrides,
  } as MarketplaceFeedNotification;
}

describe('useMarketplaceNotificationFeed', () => {
  afterEach(() => vi.useRealTimers());

  beforeEach(() => {
    vi.clearAllMocks();
    config.mode = 'sandbox';
    config.currentUserPubky = OWNER;
    config.isLoggingOut = false;
    config.marketplaceSession = null;
    vi.mocked(CommerceController.getMarketplaceFeedNotifications).mockResolvedValue([feedItem()]);
    vi.mocked(CommerceController.markAllMarketplaceNotificationsRead).mockResolvedValue(undefined);
  });

  it('loads normalized feed items from the controller', async () => {
    const { result } = renderHook(() => useMarketplaceNotificationFeed());

    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(result.current.items[0]).toMatchObject({ source: 'marketplace', type: 'offer_received' });
  });

  it('returns nothing and never fetches when no transactional backend is configured', async () => {
    config.mode = 'unavailable';

    const { result } = renderHook(() => useMarketplaceNotificationFeed());

    await waitFor(() => expect(result.current.items).toEqual([]));
    expect(CommerceController.getMarketplaceFeedNotifications).not.toHaveBeenCalled();
  });

  it('keeps a row highlighted for this mount even after a refresh reports it read', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useMarketplaceNotificationFeed());
    await act(async () => {});
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0].isUnread).toBe(true);

    // Mark-all-read on page entry flips the backend row to read; the row the
    // user is looking at keeps its highlight, mirroring the social list's
    // frozen lastRead.
    vi.mocked(CommerceController.getMarketplaceFeedNotifications).mockResolvedValue([feedItem({ isUnread: false })]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    vi.useRealTimers();

    await waitFor(() => expect(result.current.items[0].isUnread).toBe(true));
  });

  it('does not highlight rows that were already read when first seen', async () => {
    vi.mocked(CommerceController.getMarketplaceFeedNotifications).mockResolvedValue([feedItem({ isUnread: false })]);

    const { result } = renderHook(() => useMarketplaceNotificationFeed());

    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(result.current.items[0].isUnread).toBe(false);
  });

  it('keeps the last loaded items when a refresh fails, so the shared surface never blanks on commerce errors', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useMarketplaceNotificationFeed());
    await act(async () => {});
    expect(result.current.items).toHaveLength(1);

    vi.mocked(CommerceController.getMarketplaceFeedNotifications).mockRejectedValue(new Error('backend down'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    vi.useRealTimers();

    expect(result.current.items).toHaveLength(1);
  });

  it('delegates mark-all-read to the controller, which no-ops outside the sandbox', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useMarketplaceNotificationFeed());
    await act(async () => {});
    expect(result.current.items).toHaveLength(1);

    await result.current.markAllRead();

    expect(CommerceController.markAllMarketplaceNotificationsRead).toHaveBeenCalledTimes(1);
  });

  it('pauses feed polling while document is hidden', async () => {
    vi.useFakeTimers();
    const setVisibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      renderHook(() => useMarketplaceNotificationFeed());
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.getMarketplaceFeedNotifications).toHaveBeenCalledTimes(1);

      setVisibility('hidden');
      await act(async () => vi.advanceTimersByTimeAsync(240_000));
      expect(CommerceController.getMarketplaceFeedNotifications).toHaveBeenCalledTimes(1);

      setVisibility('visible');
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.getMarketplaceFeedNotifications).toHaveBeenCalledTimes(2);
    } finally {
      setVisibility('visible');
    }
  });

  it('clears previous account items and unread memory on direct ACCOUNT_A to ACCOUNT_B switch', async () => {
    const sharedId = 'marketplace:018f47d2-6a27-7c23-a62f-000000000099';
    vi.mocked(CommerceController.getMarketplaceFeedNotifications)
      .mockResolvedValueOnce([feedItem({ id: sharedId, isUnread: true })])
      .mockResolvedValueOnce([feedItem({ id: sharedId, isUnread: false })]);

    const { result, rerender } = renderHook(() => useMarketplaceNotificationFeed());
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(result.current.items[0].isUnread).toBe(true);

    // Direct switch from OWNER to OTHER_OWNER while mode and session stay constant:
    // OTHER_OWNER sees the row as read and must NOT inherit OWNER's frozen unread highlight.
    config.currentUserPubky = OTHER_OWNER;
    rerender();
    await waitFor(() => expect(CommerceController.getMarketplaceFeedNotifications).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.items[0]?.isUnread).toBe(false));
  });

  it('immediately clears previous account items on direct account switch even when the new account fetch fails', async () => {
    vi.mocked(CommerceController.getMarketplaceFeedNotifications)
      .mockResolvedValueOnce([feedItem({ id: 'notif-account-a', isUnread: true })])
      .mockRejectedValueOnce(new Error('session required for account B'));

    const { result, rerender } = renderHook(() => useMarketplaceNotificationFeed());
    await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['notif-account-a']));

    config.currentUserPubky = OTHER_OWNER;
    rerender();

    // Account A's private notifications disappear immediately and never linger when Account B fails.
    expect(result.current.items).toEqual([]);
    await waitFor(() => expect(CommerceController.getMarketplaceFeedNotifications).toHaveBeenCalledTimes(2));
    expect(result.current.items).toEqual([]);
  });

  it('preserves items and frozen unread highlights when only marketplaceSession refreshes for the same account', async () => {
    config.mode = 'transaction-service';
    config.marketplaceSession = { pubky: OWNER, issuedAt: '2026-11-30T10:00:00.000Z' };
    vi.mocked(CommerceController.getMarketplaceFeedNotifications)
      .mockResolvedValueOnce([feedItem({ id: 'notif-same-user', isUnread: true })])
      .mockResolvedValueOnce([feedItem({ id: 'notif-same-user', isUnread: false })]);

    const { result, rerender } = renderHook(() => useMarketplaceNotificationFeed());
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(result.current.items[0].isUnread).toBe(true);

    // Refreshing marketplaceSession for the same account keeps items and frozen unread highlight intact.
    config.marketplaceSession = { pubky: OWNER, issuedAt: '2026-11-30T11:00:00.000Z' };
    rerender();
    expect(result.current.items).toHaveLength(1);
    await waitFor(() => expect(CommerceController.getMarketplaceFeedNotifications).toHaveBeenCalledTimes(2));
    expect(result.current.items[0].isUnread).toBe(true);
  });

  it('fences late feed reads after cross-tab AUTH_EPOCH_KEY bump before BroadcastChannel cleanup and synchronously masks on storage event', async () => {
    const lateRead = Promise.withResolvers<MarketplaceFeedNotification[]>();
    const postEpochRead = Promise.withResolvers<MarketplaceFeedNotification[]>();
    vi.mocked(CommerceController.getMarketplaceFeedNotifications)
      .mockReturnValueOnce(lateRead.promise)
      .mockReturnValueOnce(postEpochRead.promise);

    const first = renderHook(() => useMarketplaceNotificationFeed());
    await waitFor(() => expect(CommerceController.getMarketplaceFeedNotifications).toHaveBeenCalledTimes(1));

    // Another tab bumps AUTH_EPOCH_KEY while initial read is in flight (before BroadcastChannel cleanup).
    bumpAuthEpoch();
    await act(async () => {
      lateRead.resolve([feedItem({ id: 'stale-epoch-item', isUnread: true })]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(first.result.current.items).toEqual([]);

    // Storage event restarts with the fresh epoch; a read row with the same ID must NOT inherit stale unread memory.
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_EPOCH_KEY }));
    });
    await waitFor(() => expect(CommerceController.getMarketplaceFeedNotifications).toHaveBeenCalledTimes(2));
    await act(async () => {
      postEpochRead.resolve([feedItem({ id: 'stale-epoch-item', isUnread: false })]);
    });
    await waitFor(() => expect(first.result.current.items).toHaveLength(1));
    expect(first.result.current.items[0]?.isUnread).toBe(false);
    first.unmount();

    // Another cross-tab epoch bump + storage event synchronously hides loaded items before passive effects flush.
    const observed: Array<{ beforeEffects: boolean; count: number }> = [];
    let effectsFlushed = false;
    vi.mocked(CommerceController.getMarketplaceFeedNotifications)
      .mockResolvedValueOnce([feedItem({ id: 'loaded-before-bump', isUnread: true })])
      .mockReturnValueOnce(new Promise(() => {}));

    const second = renderHook(() => {
      const value = useMarketplaceNotificationFeed();
      observed.push({ beforeEffects: !effectsFlushed, count: value.items.length });
      useEffect(() => {
        effectsFlushed = true;
      });
      return value;
    });
    await waitFor(() => expect(second.result.current.items).toHaveLength(1));

    observed.length = 0;
    effectsFlushed = false;
    bumpAuthEpoch();
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_EPOCH_KEY }));
    });
    expect(observed.length).toBeGreaterThanOrEqual(1);
    expect(observed[0]).toMatchObject({ beforeEffects: true, count: 0 });
    expect(second.result.current.items).toEqual([]);
  });

  it('synchronously masks feed items on isLoggingOut and same-tab endAuthScope() abort', async () => {
    const sharedId = 'marketplace:018f47d2-6a27-7c23-a62f-000000000077';
    vi.mocked(CommerceController.getMarketplaceFeedNotifications)
      .mockResolvedValueOnce([feedItem({ id: sharedId, isUnread: true })])
      .mockResolvedValueOnce([feedItem({ id: sharedId, isUnread: false })]);

    const { result, rerender } = renderHook(() => useMarketplaceNotificationFeed());
    await waitFor(() => expect(result.current.items[0]?.isUnread).toBe(true));

    // Same-tab endAuthScope() aborts and resets unread memory before reloading cleanly.
    await act(async () => {
      endAuthScope();
    });
    await waitFor(() => expect(CommerceController.getMarketplaceFeedNotifications).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.items[0]?.isUnread).toBe(false));

    // Flipping isLoggingOut synchronously hides items and pauses polling.
    vi.mocked(CommerceController.getMarketplaceFeedNotifications).mockClear();
    config.isLoggingOut = true;
    rerender();
    expect(result.current.items).toEqual([]);
    expect(CommerceController.getMarketplaceFeedNotifications).not.toHaveBeenCalled();
  });
});
