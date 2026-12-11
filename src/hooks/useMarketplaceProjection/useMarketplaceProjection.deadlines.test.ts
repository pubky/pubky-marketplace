import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_EPOCH_KEY, bumpAuthEpoch } from '@/controllers/auth/auth-epoch';
import { endAuthScope } from '@/controllers/auth/auth-scope';
import { buildMarketplaceListingAggregateId } from '@/libs/commerce/transaction-commands';
import { Logger } from '@/libs/logger/logger';
import { LocalCommerceService } from '@/services/local/commerce/commerce';
import { SANDBOX_PROJECTION_READ_TIMEOUT_MS } from '@/services/marketplace/marketplace';
import { MarketplaceSessionService } from '@/services/marketplace/marketplace-session';
import { MARKETPLACE_SESSION_GRANT } from '@/services/marketplace/marketplace-session-grant';
import { LISTING_SYNC_TIMEOUT_MS } from '@/services/marketplace/marketplace-transaction';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { useMarketplaceProjection } from './useMarketplaceProjection';

const SELLER = 'y'.repeat(52);
const BUYER_A = 'a'.repeat(52);
const BUYER_B = 'b'.repeat(52);

const config = vi.hoisted(() => ({
  mode: 'transaction-service' as string,
  pollIntervalMs: 300_000,
}));

vi.mock('@/config/commerce', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/commerce')>();
  return {
    ...actual,
    getCommerceAdapterMode: () => config.mode,
    getMarketplaceUrl: () => 'http://127.0.0.1:8080',
    getCommercePollIntervalMs: () => config.pollIntervalMs,
  };
});

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

function wireDurableListing(sellerPubky: string, listingId: string, serverRevision = 2) {
  return {
    aggregate_id: buildMarketplaceListingAggregateId(sellerPubky, listingId),
    seller_pubky: sellerPubky,
    listing_id: listingId,
    listing_revision: 1,
    content_hash: 'c'.repeat(64),
    server_revision: serverRevision,
    state: 'available',
    available_quantity: 1,
    reserved_quantity: 0,
    unit_price: { amount_minor: 4_500, currency: 'USD', exponent: 2 },
    sale_format: 'fixed_price',
    fulfillment_methods: ['shipping'],
    auction: null,
  };
}

function wireSandboxListing(sellerPubky: string, listingId: string, serverRevision = 4) {
  return {
    aggregateId: buildMarketplaceListingAggregateId(sellerPubky, listingId),
    sellerPubky,
    listingId,
    listingRevision: 1,
    contentHash: 'c'.repeat(64),
    serverRevision,
    state: 'available',
    availableQuantity: 1,
    reservedQuantity: 0,
    unitPrice: { amountMinor: 4_500, currency: 'USD', exponent: 2 },
    saleFormat: 'fixed_price',
    fulfillmentMethods: ['shipping'],
    auction: null,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function hungBodyResponse(status = 200): Response {
  const response = new Response(null, { status, headers: { 'content-type': 'application/json' } });
  Object.defineProperty(response, 'text', {
    value: () => new Promise<string>(() => {}),
  });
  return response;
}

function establishBuyerSession(pubky: string) {
  const expiresAt = '2099-01-01T00:00:00.000Z';
  const session = {
    token: 'A'.repeat(43),
    pubky,
    capabilities: MARKETPLACE_SESSION_GRANT,
    expiresAt,
  };
  MarketplaceSessionService.establishClaimedGrantSession(session, pubky);
  useAuthStore.setState({ currentUserPubky: pubky });
  useCommerceStore.setState({
    marketplaceSession: {
      pubky,
      capabilities: MARKETPLACE_SESSION_GRANT,
      expiresAt,
      issuedAt: new Date().toISOString(),
    },
  });
}

describe('useMarketplaceProjection end-to-end deadlines and fencing', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    vi.spyOn(LocalCommerceService, 'cacheListingProjection').mockResolvedValue(undefined);
    setVisibility('visible');
    config.mode = 'transaction-service';
    config.pollIntervalMs = 300_000;
    MarketplaceSessionService.clearSession();
    useAuthStore.setState({ currentUserPubky: null, isLoggingOut: false });
    useCommerceStore.setState({ marketplaceSession: null });
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    MarketplaceSessionService.clearSession();
    useAuthStore.setState({ currentUserPubky: null, isLoggingOut: false });
    useCommerceStore.setState({ marketplaceSession: null });
    setVisibility('visible');
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['pending_fetch', 'pending_body'] as const)(
    'durable mode: bounds a stalled listing.sync POST (%s) so focus and Retry load the listing after 3 minutes',
    async (stallKind) => {
      establishBuyerSession(BUYER_A);
      let syncSignal: AbortSignal | undefined;
      let getCount = 0;
      let syncCount = 0;

      fetchMock.mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes('/v1/listings/')) {
          getCount += 1;
          if (getCount === 1) return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: 'missing' } });
          return jsonResponse(200, wireDurableListing(SELLER, 'boots_01', 3));
        }
        if (url.endsWith('/v1/commands')) {
          syncCount += 1;
          syncSignal = init?.signal ?? undefined;
          if (stallKind === 'pending_fetch') return await new Promise<Response>(() => {});
          return hungBodyResponse(200);
        }
        throw new Error(`unexpected fetch: ${url}`);
      });

      const { result } = renderHook(() => useMarketplaceProjection(SELLER, 'boots_01'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(getCount).toBe(1);
      expect(syncCount).toBe(1);

      // Simulate 3 minutes passing (past LISTING_SYNC_TIMEOUT_MS = 15s).
      await act(async () => vi.advanceTimersByTimeAsync(180_000));
      expect(syncSignal?.aborted).toBe(true);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.projection).toBeNull();

      // Returning focus to the tab fires a second listing GET and loads the listing.
      window.dispatchEvent(new Event('focus'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(getCount).toBe(2);
      expect(result.current.projection).toMatchObject({ listingId: 'boots_01', serverRevision: 3 });
      expect(result.current.error).toBeNull();

      // Clicking Retry (refresh) also triggers another listing GET cleanly.
      act(() => result.current.refresh());
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(getCount).toBe(3);
      expect(LISTING_SYNC_TIMEOUT_MS).toBe(15_000);
    },
  );

  it.each(['pending_fetch', 'pending_body'] as const)(
    'sandbox mode: bounds a stalled listing GET (%s) so focus and Retry load the listing after 3 minutes',
    async (stallKind) => {
      config.mode = 'sandbox';
      let firstSignal: AbortSignal | undefined;
      let getCount = 0;

      fetchMock.mockImplementation(async (_input, init) => {
        getCount += 1;
        if (getCount === 1) {
          firstSignal = init?.signal ?? undefined;
          if (stallKind === 'pending_fetch') return await new Promise<Response>(() => {});
          return hungBodyResponse(200);
        }
        return jsonResponse(200, wireSandboxListing(SELLER, 'boots_01', 5));
      });

      const { result } = renderHook(() => useMarketplaceProjection(SELLER, 'boots_01'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(getCount).toBe(1);

      // Simulate 3 minutes passing (past SANDBOX_PROJECTION_READ_TIMEOUT_MS = 15s).
      await act(async () => vi.advanceTimersByTimeAsync(180_000));
      expect(firstSignal?.aborted).toBe(true);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.projection).toBeNull();

      // Returning focus triggers a second listing GET and loads the listing.
      window.dispatchEvent(new Event('focus'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(getCount).toBe(2);
      expect(result.current.projection).toMatchObject({ listingId: 'boots_01', serverRevision: 5 });
      expect(result.current.error).toBeNull();

      // Clicking Retry (refresh) also loads cleanly.
      act(() => result.current.refresh());
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(getCount).toBe(3);
      expect(SANDBOX_PROJECTION_READ_TIMEOUT_MS).toBe(15_000);
    },
  );

  it('prevents a late sandbox listing response from overwriting a switched listing or Dexie cache', async () => {
    config.mode = 'sandbox';
    let resolveFirst: ((response: Response) => void) | undefined;
    const upsertSpy = vi.mocked(LocalCommerceService.cacheListingProjection);

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('first_item')) {
        return await new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return jsonResponse(200, wireSandboxListing(SELLER, 'second_item', 9));
    });

    const { result, rerender } = renderHook(({ listingId }) => useMarketplaceProjection(SELLER, listingId), {
      initialProps: { listingId: 'first_item' },
    });
    await act(async () => vi.advanceTimersByTimeAsync(0));

    // Switch to second_item while first_item GET is still pending.
    rerender({ listingId: 'second_item' });
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(result.current.projection).toMatchObject({ listingId: 'second_item', serverRevision: 9 });
    upsertSpy.mockClear();

    // First response arrives late: must not overwrite second_item state or write first_item to Dexie.
    await act(async () => {
      resolveFirst?.(jsonResponse(200, wireSandboxListing(SELLER, 'first_item', 1)));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.projection).toMatchObject({ listingId: 'second_item', serverRevision: 9 });
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it('prevents a late durable listing.sync or GET from updating state or triggering follow-up reads after session switch', async () => {
    establishBuyerSession(BUYER_A);
    let resolveSyncA: ((response: Response) => void) | undefined;
    const fetchCalls: string[] = [];
    const upsertSpy = vi.mocked(LocalCommerceService.cacheListingProjection);

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      fetchCalls.push(url);
      if (url.endsWith('/v1/commands')) {
        return await new Promise<Response>((resolve) => {
          resolveSyncA = resolve;
        });
      }
      if (fetchCalls.length === 1) {
        return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: 'missing' } });
      }
      return jsonResponse(200, wireDurableListing(SELLER, 'boots_01', 12));
    });

    const { result } = renderHook(() => useMarketplaceProjection(SELLER, 'boots_01'));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(fetchCalls).toHaveLength(2); // GET 404 + POST listing.sync pending for BUYER_A.

    // Switch signed-in buyer session while BUYER_A's listing.sync is still pending.
    act(() => {
      establishBuyerSession(BUYER_B);
    });
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(result.current.projection).toMatchObject({ listingId: 'boots_01', serverRevision: 12 });
    const callsAfterSwitch = fetchCalls.length;
    upsertSpy.mockClear();

    // BUYER_A's stale listing.sync settles late: must not trigger a follow-up GET, alter projection, or write Dexie.
    await act(async () => {
      resolveSyncA?.(
        jsonResponse(200, {
          ok: true,
          version: 1,
          command_id: '00000000-0000-4000-8000-000000000799',
          aggregate_id: buildMarketplaceListingAggregateId(SELLER, 'boots_01'),
          revision: 1,
          event_ids: [],
          result: {
            kind: 'listing',
            listing: { aggregate_id: buildMarketplaceListingAggregateId(SELLER, 'boots_01') },
          },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchCalls).toHaveLength(callsAfterSwitch);
    expect(result.current.projection).toMatchObject({ listingId: 'boots_01', serverRevision: 12 });
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it.each(['sandbox', 'transaction-service'] as const)(
    'recovers cleanly when endAuthScope() runs mid-flight (%s) without changing currentUserPubky or marketplaceSession',
    async (mode) => {
      config.mode = mode;
      if (mode === 'transaction-service') establishBuyerSession(BUYER_A);
      let resolveFirst: ((response: Response) => void) | undefined;
      let calls = 0;
      const upsertSpy = vi.mocked(LocalCommerceService.cacheListingProjection);

      fetchMock.mockImplementation(async () => {
        calls += 1;
        if (calls === 1) {
          return await new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return jsonResponse(
          200,
          mode === 'sandbox' ? wireSandboxListing(SELLER, 'boots_01', 8) : wireDurableListing(SELLER, 'boots_01', 8),
        );
      });

      const { result } = renderHook(() => useMarketplaceProjection(SELLER, 'boots_01'));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(calls).toBe(1);
      expect(result.current.isLoading).toBe(true);

      // Same-tab endAuthScope() fires (e.g., guest boot cleanup or skipped logout) with unchanged store state.
      await act(async () => {
        endAuthScope();
        await vi.advanceTimersByTimeAsync(0);
      });

      // Effect restarts with a fresh authScope, loads the projection cleanly, and does not stick in isLoading: true.
      expect(calls).toBe(2);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.projection).toMatchObject({ listingId: 'boots_01', serverRevision: 8 });
      upsertSpy.mockClear();

      // Pre-abort response settles late: must be ignored and never overwrite state or Dexie.
      await act(async () => {
        resolveFirst?.(
          jsonResponse(
            200,
            mode === 'sandbox' ? wireSandboxListing(SELLER, 'boots_01', 1) : wireDurableListing(SELLER, 'boots_01', 1),
          ),
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(result.current.projection).toMatchObject({ listingId: 'boots_01', serverRevision: 8 });
      expect(upsertSpy).not.toHaveBeenCalled();
    },
  );

  it('pauses polling cleanly while isLoggingOut is true and resumes once logout completes or cancels', async () => {
    config.mode = 'sandbox';
    fetchMock.mockResolvedValue(jsonResponse(200, wireSandboxListing(SELLER, 'boots_01', 6)));
    useAuthStore.setState({ currentUserPubky: BUYER_A, isLoggingOut: true });

    const { result } = renderHook(() => useMarketplaceProjection(SELLER, 'boots_01'));
    await act(async () => vi.advanceTimersByTimeAsync(0));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.isLoading).toBe(false);

    await act(async () => {
      useAuthStore.setState({ currentUserPubky: null, isLoggingOut: false });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.projection).toMatchObject({ serverRevision: 6 });
  });

  it('fences cross-tab bumpAuthEpoch() from writing stale projections to state or Dexie and recovers on storage event', async () => {
    establishBuyerSession(BUYER_A);
    let resolveFirst: ((response: Response) => void) | undefined;
    let calls = 0;
    const upsertSpy = vi.mocked(LocalCommerceService.cacheListingProjection);

    fetchMock.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return await new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return jsonResponse(200, wireDurableListing(SELLER, 'boots_01', 14));
    });

    const { result } = renderHook(() => useMarketplaceProjection(SELLER, 'boots_01'));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(calls).toBe(1);

    // Another tab signs out and bumps authEpoch before BroadcastChannel/storage settles.
    bumpAuthEpoch();

    // First response arrives late: must be fenced from state and Dexie.
    await act(async () => {
      resolveFirst?.(jsonResponse(200, wireDurableListing(SELLER, 'boots_01', 1)));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.projection).toBeNull();
    expect(upsertSpy).not.toHaveBeenCalled();

    // Storage event on AUTH_EPOCH_KEY restarts the effect cleanly instead of sticking in isLoading: true.
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: AUTH_EPOCH_KEY }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls).toBe(2);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.projection).toMatchObject({ serverRevision: 14 });

    // Manual Retry (refresh) also continues working cleanly under the updated authEpoch.
    await act(async () => {
      result.current.refresh();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls).toBe(3);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.projection).toMatchObject({ serverRevision: 14 });
  });

  it('fences an account-only switch (with mode and marketplaceSession constant) from overwriting new account state', async () => {
    config.mode = 'sandbox';
    useAuthStore.setState({ currentUserPubky: BUYER_A });
    let resolveA: ((response: Response) => void) | undefined;
    let calls = 0;
    const upsertSpy = vi.mocked(LocalCommerceService.cacheListingProjection);

    fetchMock.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return await new Promise<Response>((resolve) => {
          resolveA = resolve;
        });
      }
      return jsonResponse(200, wireSandboxListing(SELLER, 'boots_01', 21));
    });

    const { result } = renderHook(() => useMarketplaceProjection(SELLER, 'boots_01'));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(calls).toBe(1);

    await act(async () => {
      useAuthStore.setState({ currentUserPubky: BUYER_B });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls).toBe(2);
    expect(result.current.projection).toMatchObject({ serverRevision: 21 });
    upsertSpy.mockClear();

    await act(async () => {
      resolveA?.(jsonResponse(200, wireSandboxListing(SELLER, 'boots_01', 1)));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.projection).toMatchObject({ serverRevision: 21 });
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it('fences a mode-only switch (with account and session constant) from applying stale sandbox responses', async () => {
    config.mode = 'sandbox';
    establishBuyerSession(BUYER_A);
    let resolveSandbox: ((response: Response) => void) | undefined;
    const upsertSpy = vi.mocked(LocalCommerceService.cacheListingProjection);

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('?aggregateId=')) {
        return await new Promise<Response>((resolve) => {
          resolveSandbox = resolve;
        });
      }
      return jsonResponse(200, wireDurableListing(SELLER, 'boots_01', 30));
    });

    const { result, rerender } = renderHook(() => useMarketplaceProjection(SELLER, 'boots_01'));
    await act(async () => vi.advanceTimersByTimeAsync(0));

    config.mode = 'transaction-service';
    rerender();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(result.current.projection).toMatchObject({ serverRevision: 30 });
    upsertSpy.mockClear();

    await act(async () => {
      resolveSandbox?.(jsonResponse(200, wireSandboxListing(SELLER, 'boots_01', 2)));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.projection).toMatchObject({ serverRevision: 30 });
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it('does not let an in-flight listing_deleted sync clobber a manual Retry (refresh) budget', async () => {
    establishBuyerSession(BUYER_A);
    const aggregateId = buildMarketplaceListingAggregateId(SELLER, 'boots_01');
    let resolveFirstSync: ((response: Response) => void) | undefined;
    let getCount = 0;
    let syncCount = 0;

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/v1/listings/')) {
        getCount += 1;
        if (getCount === 1) return jsonResponse(404, { ok: false, error: { code: 'NOT_FOUND', message: 'missing' } });
        return jsonResponse(200, wireDurableListing(SELLER, 'boots_01', 42));
      }
      if (url.endsWith('/v1/commands')) {
        syncCount += 1;
        return await new Promise<Response>((resolve) => {
          resolveFirstSync = resolve;
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    const { result } = renderHook(() => useMarketplaceProjection(SELLER, 'boots_01'));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(getCount).toBe(1);
    expect(syncCount).toBe(1);

    // User clicks Retry while the first listing.sync is still in flight.
    act(() => result.current.refresh());

    // First sync finishes with listing_deleted; Retry's fresh budget must NOT be clobbered and restarted tick must load the listing.
    await act(async () => {
      resolveFirstSync?.(
        jsonResponse(200, {
          ok: true,
          version: 1,
          command_id: '00000000-0000-4000-8000-000000000800',
          aggregate_id: aggregateId,
          revision: 2,
          event_ids: [],
          result: { kind: 'listing_deleted', listing: { aggregate_id: aggregateId, server_revision: 2 } },
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(getCount).toBe(2);
    expect(result.current.listingRemoved).toBe(false);
    expect(result.current.projection).toMatchObject({ serverRevision: 42 });
  });
});
