import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderPushRow, StorePushOverview } from '@/application/connectors/connectors';
import { ConnectorsController } from '@/controllers/connectors/connectors';
import { connectorAlertSchema, connectorPushSchema } from '@/libs/commerce/connectors';
import { toast } from '@/molecules/Toaster/toast';
import { bareHttpFailure, connectorRefusal } from '@/test-utils/connector-errors';
import { connectionFixture } from '@/test-utils/connector-fixtures';
import { setStoreSeller } from '@/test-utils/store-mode';
import { resetConnectorsUnavailableMemoForTests, useConnectorPushStatus } from './useConnectorPushStatus';

const mode = vi.hoisted(() => ({ value: 'transaction-service' as string }));
const authState = vi.hoisted(() => ({ currentUserPubky: 'y'.repeat(52) as string | null }));
const commerceState = vi.hoisted(() => ({
  marketplaceSession: { issuedAt: '2026-10-15T12:00:00.000Z' } as { issuedAt: string } | null,
}));

vi.mock('@/config/commerce', async () => {
  const actual = await vi.importActual<typeof import('@/config/commerce')>('@/config/commerce');
  return { ...actual, getCommerceAdapterMode: () => mode.value };
});

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string | null }) => unknown) =>
    selector({ currentUserPubky: authState.currentUserPubky }),
}));

vi.mock('@/stores/commerce/commerce.store', () => ({
  useCommerceStore: (selector: (state: { marketplaceSession: { issuedAt: string } | null }) => unknown) =>
    selector({ marketplaceSession: commerceState.marketplaceSession }),
}));

vi.mock('@/controllers/connectors/connectors', () => ({
  ConnectorsController: { fetchPushOverview: vi.fn(), commitRetryPush: vi.fn(), commitResolveAlert: vi.fn() },
}));

vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));

const connection = connectionFixture({
  id: 'c1',
  provider: 'woocommerce',
  domain: 'dezentralshop.ch',
  status: 'connected',
  scopes: ['read_write'],
});

function push(id: string, overrides: Record<string, unknown> = {}) {
  return connectorPushSchema.parse({
    id: `push-${id}`,
    pubkyOrderId: `order-${id}`,
    provider: 'woocommerce',
    state: 'created',
    externalId: '501',
    createdAt: '2026-10-15T12:00:00.000Z',
    updatedAt: '2026-10-15T12:00:00.000Z',
    ...overrides,
  });
}

function alert(id: string, kind: string, orderId: string | null) {
  return connectorAlertSchema.parse({
    id,
    connectionId: 'c1',
    kind,
    pubkyOrderId: orderId,
    createdAt: '2026-10-15T12:00:00.000Z',
  });
}

function overview(overrides: Partial<StorePushOverview> = {}): StorePushOverview {
  return { connections: [connection], pushes: [], alerts: [], ...overrides };
}

const quarantined = push('2', {
  state: 'quarantined',
  quarantineReason: 'unmapped_variant',
  quarantineSeverity: 'action_required',
});

describe('useConnectorPushStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mode.value = 'transaction-service';
    authState.currentUserPubky = 'y'.repeat(52);
    commerceState.marketplaceSession = { issuedAt: '2026-10-15T12:00:00.000Z' };
    resetConnectorsUnavailableMemoForTests();
  });

  afterEach(() => setStoreSeller(undefined));

  it('is hidden for a seller with no store and no alerts', async () => {
    vi.mocked(ConnectorsController.fetchPushOverview).mockResolvedValue(overview({ connections: [] }));
    const { result } = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(ConnectorsController.fetchPushOverview).toHaveBeenCalled());
    expect(result.current.visible).toBe(false);
  });

  it.each(['needs_attention', 'error'] as const)('is shown for a store that is in %s status', async (status) => {
    vi.mocked(ConnectorsController.fetchPushOverview).mockResolvedValue(
      overview({ connections: [connectionFixture({ ...connection, status })] }),
    );
    const { result } = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(result.current.visible).toBe(true));
  });

  it('is hidden when the service cannot be read, such as connectors switched off', async () => {
    vi.mocked(ConnectorsController.fetchPushOverview).mockRejectedValue(connectorRefusal('connectors_disabled', 404));
    const { result } = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(ConnectorsController.fetchPushOverview).toHaveBeenCalled());
    expect(result.current.visible).toBe(false);
  });

  it('does not read outside the durable mode', () => {
    mode.value = 'sandbox';
    renderHook(() => useConnectorPushStatus());
    expect(ConnectorsController.fetchPushOverview).not.toHaveBeenCalled();
  });

  it('does not read in a store the signed-in seller does not sell in, and reads in its own store', async () => {
    vi.mocked(ConnectorsController.fetchPushOverview).mockResolvedValue(overview());
    setStoreSeller('s'.repeat(52));
    const elsewhere = renderHook(() => useConnectorPushStatus());
    expect(ConnectorsController.fetchPushOverview).not.toHaveBeenCalled();
    expect(elsewhere.result.current.visible).toBe(false);
    elsewhere.unmount();

    setStoreSeller('y'.repeat(52));
    const own = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(own.result.current.visible).toBe(true));
  });

  it('stops asking for a while once the service says it has no connectors, so Orders is not refused on every visit', async () => {
    vi.mocked(ConnectorsController.fetchPushOverview).mockRejectedValue(connectorRefusal('connectors_disabled', 404));
    const first = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(1));
    expect(first.result.current.visible).toBe(false);
    first.unmount();

    const second = renderHook(() => useConnectorPushStatus());
    await act(async () => {});

    expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(1);
    expect(second.result.current.visible).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });

  it('asks again after the pause, in case the server has connectors by then', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.mocked(ConnectorsController.fetchPushOverview).mockRejectedValueOnce(
        connectorRefusal('connectors_disabled', 404),
      );
      const first = renderHook(() => useConnectorPushStatus());
      await waitFor(() => expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(1));
      first.unmount();

      vi.setSystemTime(Date.now() + 11 * 60_000);
      vi.mocked(ConnectorsController.fetchPushOverview).mockResolvedValue(overview());
      const second = renderHook(() => useConnectorPushStatus());

      await waitFor(() => expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(second.result.current.visible).toBe(true));
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not pause for a failure that is not "no connectors", such as a 503', async () => {
    vi.mocked(ConnectorsController.fetchPushOverview).mockRejectedValue(bareHttpFailure(503));
    const first = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(1));
    first.unmount();

    renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(2));
  });

  it('separates orders that need action from the ones in the store', async () => {
    vi.mocked(ConnectorsController.fetchPushOverview).mockResolvedValue(
      overview({
        pushes: [
          { connection, push: push('1') },
          { connection, push: quarantined },
          {
            connection,
            push: push('3', {
              state: 'quarantined',
              quarantineReason: 'order_cancelled_before_push',
              quarantineSeverity: 'info',
            }),
          },
        ],
      }),
    );
    const { result } = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(result.current.visible).toBe(true));

    expect(result.current.needsAttention.map((row) => row.push.pubkyOrderId)).toEqual(['order-2']);
    expect(result.current.pushes).toHaveLength(3);
  });

  it.each(['variant_mapping_error', 'refund_reversed_after_mirror', 'push_total_mismatch', 'listings_unmapped'])(
    'keeps a %s alert in the list, because it has no push row to fold into',
    async (kind) => {
      vi.mocked(ConnectorsController.fetchPushOverview).mockResolvedValue(
        overview({
          pushes: [{ connection, push: push('1') }],
          alerts: [
            alert('n1', kind, kind === 'listings_unmapped' || kind === 'variant_mapping_error' ? null : 'order-1'),
          ],
        }),
      );
      const { result } = renderHook(() => useConnectorPushStatus());
      await waitFor(() => expect(result.current.visible).toBe(true));

      expect(result.current.alerts.map((entry) => entry.kind)).toEqual([kind]);
      expect(result.current.needsAttention).toEqual([]);
    },
  );

  it('shows an alert once: the push_quarantined alert of a listed order folds into its row', async () => {
    vi.mocked(ConnectorsController.fetchPushOverview).mockResolvedValue(
      overview({
        pushes: [{ connection, push: quarantined }],
        alerts: [alert('a1', 'push_quarantined', 'order-2'), alert('a2', 'merchant_cancelled', 'order-9')],
      }),
    );
    const { result } = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(result.current.visible).toBe(true));

    expect(result.current.alerts.map((entry) => entry.id)).toEqual(['a2']);
  });

  it('retries a quarantined order and shows it as sending', async () => {
    const row: OrderPushRow = { connection, push: quarantined };
    vi.mocked(ConnectorsController.fetchPushOverview).mockResolvedValue(overview({ pushes: [row] }));
    vi.mocked(ConnectorsController.commitRetryPush).mockResolvedValue(
      push('2', { state: 'sending', quarantineReason: null, quarantineSeverity: null }),
    );
    const { result } = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(result.current.visible).toBe(true));

    await act(async () => {
      expect(await result.current.retry(row)).toBe(true);
    });

    expect(ConnectorsController.commitRetryPush).toHaveBeenCalledWith('c1', 'order-2');
    expect(result.current.pushes[0]?.push.state).toBe('sending');
    expect(result.current.needsAttention).toEqual([]);
  });

  it.each([
    ['not_retryable', 'This order is not waiting for a retry any more.'],
    ['already_created', 'This order is already in your store.'],
  ])('explains a %s refusal', async (reason, description) => {
    const row: OrderPushRow = { connection, push: quarantined };
    vi.mocked(ConnectorsController.fetchPushOverview).mockResolvedValue(overview({ pushes: [row] }));
    vi.mocked(ConnectorsController.commitRetryPush).mockRejectedValue(connectorRefusal(reason));
    const { result } = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(result.current.visible).toBe(true));

    await act(async () => {
      expect(await result.current.retry(row)).toBe(false);
    });

    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'error', description }));
    expect(result.current.pushes[0]?.push.state).toBe('quarantined');
  });

  it('dismisses an alert', async () => {
    vi.mocked(ConnectorsController.fetchPushOverview).mockResolvedValue(
      overview({ alerts: [alert('a2', 'merchant_cancelled', 'order-9')] }),
    );
    vi.mocked(ConnectorsController.commitResolveAlert).mockResolvedValue();
    const { result } = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(result.current.alerts).toHaveLength(1));

    await act(async () => {
      expect(await result.current.dismissAlert('a2')).toBe(true);
    });

    expect(ConnectorsController.commitResolveAlert).toHaveBeenCalledWith('a2');
    expect(result.current.alerts).toEqual([]);
  });

  it('pauses in-flight push polling when hidden, resumes on visibility, and deduplicates overlapping polls', async () => {
    vi.useFakeTimers();
    const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    try {
      const sendingRow: OrderPushRow = { connection, push: push('1', { state: 'sending' }) };
      let resolveSlow!: (value: StorePushOverview) => void;
      vi.mocked(ConnectorsController.fetchPushOverview)
        .mockResolvedValueOnce(overview({ pushes: [sendingRow] }))
        .mockImplementationOnce(
          () =>
            new Promise<StorePushOverview>((resolve) => {
              resolveSlow = resolve;
            }),
        )
        .mockResolvedValue(overview({ pushes: [sendingRow] }));

      renderHook(() => useConnectorPushStatus());
      await act(async () => {});
      expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(1);

      // Hide tab before the 30s timer elapses: no poll runs while hidden.
      visibilitySpy.mockReturnValue('hidden');
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(1);

      // Return to visible: starts one slow poll; a duplicate visibility event while in flight is deduplicated.
      visibilitySpy.mockReturnValue('visible');
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(2);

      await act(async () => {
        resolveSlow(overview({ pushes: [sendingRow] }));
      });
    } finally {
      visibilitySpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('queues a trailing reload when marketplaceSession arrives while the initial load is still in flight', async () => {
    commerceState.marketplaceSession = null;
    let rejectUnauth!: (err: unknown) => void;
    const authenticatedOverview = overview({ alerts: [alert('a9', 'merchant_cancelled', 'order-9')] });
    vi.mocked(ConnectorsController.fetchPushOverview)
      .mockImplementationOnce(
        () =>
          new Promise<StorePushOverview>((_resolve, reject) => {
            rejectUnauth = reject;
          }),
      )
      .mockResolvedValueOnce(authenticatedOverview);

    const { result, rerender } = renderHook(() => useConnectorPushStatus());
    expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(1);

    // Session arrives while the first unauthenticated load is still in flight.
    commerceState.marketplaceSession = { issuedAt: '2026-10-15T12:05:00.000Z' };
    rerender();

    // First load settles; the queued authenticated reload must execute immediately.
    await act(async () => {
      rejectUnauth(bareHttpFailure(401));
    });

    await waitFor(() => expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.alerts.map((entry) => entry.id)).toEqual(['a9']));
  });

  it('immediately clears stale cross-account overview on account switch and loads the new account once settled', async () => {
    const accountAOverview = overview({ alerts: [alert('a-old', 'merchant_cancelled', 'order-a')] });
    const accountBOverview = overview({ alerts: [alert('b-new', 'merchant_cancelled', 'order-b')] });
    let resolveInFlightA!: (value: StorePushOverview) => void;
    vi.mocked(ConnectorsController.fetchPushOverview)
      .mockResolvedValueOnce(accountAOverview)
      .mockImplementationOnce(
        () =>
          new Promise<StorePushOverview>((resolve) => {
            resolveInFlightA = resolve;
          }),
      )
      .mockResolvedValueOnce(accountBOverview);

    const { result, rerender } = renderHook(() => useConnectorPushStatus());
    await waitFor(() => expect(result.current.alerts.map((entry) => entry.id)).toEqual(['a-old']));

    // Trigger a second in-flight request for Account A (e.g. session refresh), then switch to Account B.
    commerceState.marketplaceSession = { issuedAt: '2026-10-15T12:01:00.000Z' };
    rerender();
    expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(2);

    authState.currentUserPubky = 'b'.repeat(52);
    commerceState.marketplaceSession = { issuedAt: '2026-10-15T12:02:00.000Z' };
    rerender();
    // Stale Account A alerts are cleared immediately on render.
    expect(result.current.alerts).toEqual([]);
    expect(result.current.visible).toBe(false);

    // Account A's late response is discarded and Account B's queued reload fires.
    await act(async () => {
      resolveInFlightA(accountAOverview);
    });

    await waitFor(() => expect(ConnectorsController.fetchPushOverview).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.alerts.map((entry) => entry.id)).toEqual(['b-new']));
  });
});
