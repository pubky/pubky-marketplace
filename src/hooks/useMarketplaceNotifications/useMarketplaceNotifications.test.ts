import { useEffect } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_EPOCH_KEY, bumpAuthEpoch } from '@/controllers/auth/auth-epoch';
import { endAuthScope } from '@/controllers/auth/auth-scope';
import { CommerceController } from '@/controllers/commerce/commerce';
import { AppError } from '@/libs/error/error';
import { ClientErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import type {
  MarketplaceNotificationEntry,
  MarketplaceNotificationPreferences,
} from '@/services/marketplace/marketplace';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { useMarketplaceNotifications } from './useMarketplaceNotifications';

const OWNER = 'y'.repeat(52);
const OTHER_OWNER = 'z'.repeat(52);
const ACTOR = 'b'.repeat(52);
const NOTIFICATION_ID = '00000000-0000-4000-8000-000000000980';

const config = vi.hoisted(() => ({
  mode: 'sandbox' as string,
  currentUserPubky: 'y'.repeat(52) as string | null,
  isLoggingOut: false,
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

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getMarketplaceNotifications: vi.fn(),
    getMarketplaceNotificationPreferences: vi.fn(),
    executeMarketplaceCommand: vi.fn(),
  },
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: vi.fn(),
}));

vi.mock('@/libs/logger/logger', () => ({
  Logger: { error: vi.fn(), warn: vi.fn() },
}));

describe('useMarketplaceNotifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    config.mode = 'sandbox';
    config.currentUserPubky = OWNER;
    config.isLoggingOut = false;
    useCommerceStore.getState().reset();
    vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000981');
    vi.mocked(CommerceController.getMarketplaceNotifications).mockResolvedValue([
      {
        id: NOTIFICATION_ID,
        revision: 1,
        recipientPubky: OWNER,
        actorPubky: ACTOR,
        type: 'offer_received',
        aggregateId: 'offer:test',
        createdAt: '2026-08-19T23:00:00.000Z',
        readAt: null,
      },
    ]);
    vi.mocked(CommerceController.getMarketplaceNotificationPreferences).mockResolvedValue({
      ownerPubky: OWNER,
      revision: 1,
      messages: true,
      offers: true,
      bids: true,
      auctions: true,
      updatedAt: '2026-08-19T23:00:00.000Z',
    });
    vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValue({
      ok: true,
      version: 1,
      commandId: '00000000-0000-4000-8000-000000000981',
      aggregateId: `notification:${NOTIFICATION_ID}`,
      revision: 2,
      eventIds: ['00000000-0000-4000-8000-000000000982'],
      result: { kind: 'notification' },
    });
  });

  it('marks unread notifications with their current revisions', async () => {
    const { result } = renderHook(() => useMarketplaceNotifications());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.markAllRead());

    expect(CommerceController.executeMarketplaceCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        aggregateId: `notification:${NOTIFICATION_ID}`,
        expectedRevision: 1,
        kind: 'notification.mark_read',
      }),
    );
    expect(result.current.unreadCount).toBe(0);
  });

  it('updates all preference categories under one revisioned command', async () => {
    const { result } = renderHook(() => useMarketplaceNotifications());
    await waitFor(() => expect(result.current.preferences?.revision).toBe(1));

    await act(() =>
      result.current.updatePreferences({
        messages: false,
        offers: true,
        bids: true,
        auctions: true,
      }),
    );

    expect(CommerceController.executeMarketplaceCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        aggregateId: `notification_preferences:${OWNER}`,
        expectedRevision: 1,
        kind: 'notification.preferences.update',
        payload: { messages: false, offers: true, bids: true, auctions: true },
      }),
    );
  });

  it('reads notifications but never preferences in transaction-service mode', async () => {
    config.mode = 'transaction-service';
    vi.mocked(CommerceController.getMarketplaceNotifications).mockResolvedValue([
      {
        // Durable notifications are immutable outbox rows: no revision.
        id: NOTIFICATION_ID,
        recipientPubky: OWNER,
        actorPubky: ACTOR,
        type: 'order_shipped',
        aggregateId: 'order:00000000-0000-4000-8000-000000000983',
        createdAt: '2026-08-19T23:00:00.000Z',
        readAt: null,
      },
    ]);

    const { result } = renderHook(() => useMarketplaceNotifications());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.notifications).toHaveLength(1);
    expect(result.current.preferences).toBeNull();
    expect(result.current.canMarkRead).toBe(false);
    expect(CommerceController.getMarketplaceNotificationPreferences).not.toHaveBeenCalled();
  });

  it('does not count quarantined rows as unread or send them to mark-all-read', async () => {
    vi.mocked(CommerceController.getMarketplaceNotifications).mockResolvedValue([
      {
        kind: 'unrecognized',
        id: 'row-1',
        index: 0,
        type: 'payment_method_bound',
        createdAt: '2026-08-19T23:00:00.000Z',
      },
      {
        id: NOTIFICATION_ID,
        revision: 1,
        recipientPubky: OWNER,
        actorPubky: ACTOR,
        type: 'offer_received',
        aggregateId: 'offer:test',
        createdAt: '2026-08-19T23:00:00.000Z',
        readAt: null,
      },
    ]);

    const { result } = renderHook(() => useMarketplaceNotifications());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.unreadCount).toBe(1);
    await act(() => result.current.markAllRead());
    expect(CommerceController.executeMarketplaceCommand).toHaveBeenCalledOnce();
    expect(CommerceController.executeMarketplaceCommand).toHaveBeenCalledWith(
      expect.objectContaining({ aggregateId: `notification:${NOTIFICATION_ID}` }),
    );
  });

  it('refuses to mark read in transaction-service mode — the service has no read state', async () => {
    config.mode = 'transaction-service';
    const { result } = renderHook(() => useMarketplaceNotifications());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(() => result.current.markAllRead());

    expect(CommerceController.executeMarketplaceCommand).not.toHaveBeenCalled();
  });

  it('maps server and thrown sentinel failures to static copy', async () => {
    const sentinel = 'SENTINEL_SERVER_TEXT_notifications';
    const { toast } = await import('@/molecules/Toaster/toast');
    const { result } = renderHook(() => useMarketplaceNotifications());
    await waitFor(() => expect(result.current.preferences).not.toBeNull());

    vi.mocked(CommerceController.executeMarketplaceCommand).mockResolvedValueOnce({
      ok: false,
      error: { code: 'INVALID_STATE', message: sentinel },
    });
    await act(async () => {
      await result.current.updatePreferences({ messages: false, offers: true, bids: true, auctions: true });
    });
    expect(vi.mocked(toast).mock.calls[0]?.[0]?.description).toBeTypeOf('string');
    expect(JSON.stringify(vi.mocked(toast).mock.calls)).not.toContain(sentinel);

    vi.mocked(CommerceController.executeMarketplaceCommand).mockRejectedValueOnce(
      new AppError({
        category: ErrorCategory.Client,
        code: ClientErrorCode.CONFLICT,
        message: sentinel,
        service: ErrorService.Marketplace,
        operation: 'notifications',
      }),
    );
    await act(async () => {
      await result.current.updatePreferences({ messages: true, offers: true, bids: true, auctions: true });
    });
    expect(JSON.stringify(vi.mocked(toast).mock.calls)).not.toContain(sentinel);
  });

  it('pauses notification polling while document is hidden', async () => {
    vi.useFakeTimers();
    const setVisibility = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      renderHook(() => useMarketplaceNotifications());
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.getMarketplaceNotifications).toHaveBeenCalledTimes(1);

      setVisibility('hidden');
      await act(async () => vi.advanceTimersByTimeAsync(240_000));
      expect(CommerceController.getMarketplaceNotifications).toHaveBeenCalledTimes(1);

      setVisibility('visible');
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(CommerceController.getMarketplaceNotifications).toHaveBeenCalledTimes(2);
    } finally {
      setVisibility('visible');
      vi.useRealTimers();
    }
  });

  afterEach(() => {
    config.mode = 'sandbox';
    config.currentUserPubky = OWNER;
    config.isLoggingOut = false;
    useCommerceStore.getState().reset();
  });

  it('synchronously masks prior account notifications and preferences before effects flush and never leaks A data when B rejects', async () => {
    vi.mocked(CommerceController.getMarketplaceNotifications)
      .mockResolvedValueOnce([
        {
          id: NOTIFICATION_ID,
          revision: 1,
          recipientPubky: OWNER,
          actorPubky: ACTOR,
          type: 'offer_received',
          aggregateId: 'offer:private-a',
          createdAt: '2026-08-19T23:00:00.000Z',
          readAt: null,
        },
      ])
      .mockRejectedValueOnce(new Error('account B notifications failed'));

    const observed: Array<{
      owner: string | null;
      beforeEffects: boolean;
      notifications: MarketplaceNotificationEntry[];
      preferences: MarketplaceNotificationPreferences | null;
      unreadCount: number;
      isLoading: boolean;
      error: string | null;
      needsSession: boolean;
    }> = [];
    let effectsFlushed = false;

    const { result, rerender } = renderHook(() => {
      const value = useMarketplaceNotifications();
      observed.push({
        owner: config.currentUserPubky,
        beforeEffects: !effectsFlushed,
        notifications: value.notifications,
        preferences: value.preferences,
        unreadCount: value.unreadCount,
        isLoading: value.isLoading,
        error: value.error,
        needsSession: value.needsSession,
      });
      useEffect(() => {
        effectsFlushed = true;
      });
      return value;
    });

    await waitFor(() => expect(result.current.notifications).toHaveLength(1));
    expect(result.current.preferences?.ownerPubky).toBe(OWNER);
    expect(result.current.unreadCount).toBe(1);

    observed.length = 0;
    effectsFlushed = false;
    config.currentUserPubky = OTHER_OWNER;
    rerender();

    expect(observed.length).toBeGreaterThanOrEqual(1);
    expect(observed[0]).toMatchObject({
      owner: OTHER_OWNER,
      beforeEffects: true,
      notifications: [],
      preferences: null,
      unreadCount: 0,
      isLoading: true,
      error: null,
      needsSession: false,
    });
    expect(observed.every((snapshot) => snapshot.notifications.length === 0 && snapshot.preferences === null)).toBe(
      true,
    );

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.notifications).toEqual([]);
    expect(result.current.preferences).toBeNull();
    expect(result.current.unreadCount).toBe(0);
    expect(result.current.isLoading).toBe(false);
  });

  it('synchronously masks notifications and preferences during isLoggingOut and on cross-tab AUTH_EPOCH_KEY bump or endAuthScope()', async () => {
    let resolveLate: ((value: MarketplaceNotificationEntry[]) => void) | undefined;
    vi.mocked(CommerceController.getMarketplaceNotifications)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLate = resolve;
          }),
      )
      .mockResolvedValueOnce([]);

    const { result, rerender } = renderHook(() => useMarketplaceNotifications());
    await waitFor(() => expect(CommerceController.getMarketplaceNotifications).toHaveBeenCalledTimes(1));

    // Another tab bumps AUTH_EPOCH_KEY while initial read is in flight.
    bumpAuthEpoch();
    await act(async () => {
      resolveLate?.([
        {
          id: NOTIFICATION_ID,
          revision: 1,
          recipientPubky: OWNER,
          actorPubky: ACTOR,
          type: 'offer_received',
          aggregateId: 'offer:stale',
          createdAt: '2026-08-19T23:00:00.000Z',
          readAt: null,
        },
      ]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.notifications).toEqual([]);

    // Storage event restarts cleanly with the new epoch.
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_EPOCH_KEY }));
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(CommerceController.getMarketplaceNotifications).toHaveBeenCalledTimes(2);

    // Load data, then flip isLoggingOut: true -> synchronous masking and no polling.
    vi.mocked(CommerceController.getMarketplaceNotifications).mockResolvedValueOnce([
      {
        id: NOTIFICATION_ID,
        revision: 1,
        recipientPubky: OWNER,
        actorPubky: ACTOR,
        type: 'offer_received',
        aggregateId: 'offer:live',
        createdAt: '2026-08-19T23:00:00.000Z',
        readAt: null,
      },
    ]);
    await act(async () => {
      endAuthScope();
    });
    await waitFor(() => expect(result.current.notifications).toHaveLength(1));

    vi.mocked(CommerceController.getMarketplaceNotifications).mockClear();
    config.isLoggingOut = true;
    rerender();
    expect(result.current.notifications).toEqual([]);
    expect(result.current.preferences).toBeNull();
    expect(result.current.unreadCount).toBe(0);
    expect(result.current.isLoading).toBe(false);
    expect(CommerceController.getMarketplaceNotifications).not.toHaveBeenCalled();
  });
});
