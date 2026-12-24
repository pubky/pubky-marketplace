import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHAT_STORE_ROLES_RETRY_MAX_MS } from '@/config/chat';
import { ChatController } from '@/controllers/chat/chat';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useChatStore } from '@/stores/chat/chat.store';
import { setStoreSeller, setStoreState } from '@/test-utils/store-mode';
import { useStoreThreadRoles } from './useStoreThreadRoles';

const STORE_SELLER = 'ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u';

describe('useStoreThreadRoles', () => {
  afterEach(() => {
    setStoreState(undefined);
    setStoreSeller(undefined);
    useChatStore.getState().reset();
    useAuthStore.setState({ currentUserPubky: null });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('returns null without fetching orders or scheduling retry timers in every store mode and viewer role', async () => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(ChatController, 'fetchStoreThreadRoles').mockResolvedValue(null);

    const cases = [
      { state: { kind: 'off' } as const, viewer: 'y'.repeat(52) },
      {
        state: { kind: 'claimed', seller: STORE_SELLER, source: 'pinned', claimMode: false } as const,
        viewer: 'y'.repeat(52),
      },
      {
        state: { kind: 'claimed', seller: STORE_SELLER, source: 'pinned', claimMode: false } as const,
        viewer: STORE_SELLER,
      },
      { state: { kind: 'unclaimed', claimMode: true } as const, viewer: 'y'.repeat(52) },
      { state: { kind: 'unavailable', claimMode: true } as const, viewer: 'y'.repeat(52) },
    ];

    for (const { state, viewer } of cases) {
      setStoreState(state);
      useAuthStore.setState({ currentUserPubky: viewer });
      const { result, unmount } = renderHook(() => useStoreThreadRoles());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHAT_STORE_ROLES_RETRY_MAX_MS);
      });
      expect(result.current).toBeNull();
      unmount();
    }

    expect(fetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
