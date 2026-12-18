'use client';

import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { OrderPushRow, StorePushOverview } from '@/application/connectors/connectors';
import { getCommerceAdapterMode, isDurableCommerceMode } from '@/config/commerce';
import { ConnectorsController } from '@/controllers/connectors/connectors';
import { StoreSellerGate } from '@/controllers/store-seller-gate/store-seller-gate';
import {
  type ConnectorAlert,
  connectorErrorMessage,
  connectorRefusalReason,
  isConnectorsUnavailableError,
  pushNeedsAction,
} from '@/libs/commerce/connectors';
import { toast } from '@/molecules/Toaster/toast';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

const POLL_MS = 30_000;
const UNAVAILABLE_MEMO_MS = 10 * 60_000;

/**
 * When the service answers that it has no connectors, the Orders page stops
 * asking for a while instead of sending (and logging) the same refusal on every
 * visit. It is a fact about the server, so it is shared by every mount.
 */
let connectorsUnavailableUntil = 0;

export function resetConnectorsUnavailableMemoForTests() {
  connectorsUnavailableUntil = 0;
}

const RETRY_REFUSALS: Readonly<Record<string, string>> = {
  not_retryable: 'This order is not waiting for a retry any more.',
  already_created: 'This order is already in your store.',
  push_not_found: 'This order is no longer in the list.',
  connection_not_connected: 'This connection is not active. Reconnect it in Store connections, then retry.',
};

type ConnectorPushOverviewState = { scopeKey: string; data: StorePushOverview | null };

type ConnectorPushLoadRefs = {
  mounted: boolean;
  generation: number;
  activeScopeKey: string;
  loadInFlight: boolean;
  inFlightGeneration: number | null;
  queuedReload: boolean;
};

async function runConnectorPushLoad(
  refs: { current: ConnectorPushLoadRefs },
  setOverviewState: Dispatch<SetStateAction<ConnectorPushOverviewState>>,
  generation: number,
  targetScopeKey: string,
): Promise<void> {
  if (!targetScopeKey) return;
  const state = refs.current;
  if (Date.now() < connectorsUnavailableUntil) {
    if (state.mounted && generation === state.generation && state.activeScopeKey === targetScopeKey) {
      setOverviewState({ scopeKey: targetScopeKey, data: null });
    }
    return;
  }
  if (state.loadInFlight) {
    // A newer account/session generation must run once the superseded fetch settles;
    // duplicate ticks for the same generation stay deduplicated.
    if (generation !== state.inFlightGeneration) {
      state.queuedReload = true;
    }
    return;
  }
  state.loadInFlight = true;
  state.inFlightGeneration = generation;
  state.queuedReload = false;
  try {
    const next = await ConnectorsController.fetchPushOverview();
    if (state.mounted && generation === state.generation && state.activeScopeKey === targetScopeKey) {
      setOverviewState({ scopeKey: targetScopeKey, data: next });
    }
  } catch (error) {
    if (isConnectorsUnavailableError(error)) connectorsUnavailableUntil = Date.now() + UNAVAILABLE_MEMO_MS;
    if (state.mounted && generation === state.generation && state.activeScopeKey === targetScopeKey) {
      setOverviewState({ scopeKey: targetScopeKey, data: null });
    }
  } finally {
    state.loadInFlight = false;
    state.inFlightGeneration = null;
    if (state.mounted && state.queuedReload && state.activeScopeKey !== '') {
      state.queuedReload = false;
      void runConnectorPushLoad(refs, setOverviewState, state.generation, state.activeScopeKey);
    }
  }
}

/**
 * Which orders reached the seller's connected stores, which did not, and the
 * unresolved alerts. Pushes keep running while a store needs attention, so every
 * listed connection that is not a draft counts. Hidden (`visible` false) when
 * the seller has no such store and no alert, or the service has no connectors
 * (`connectors_disabled`), so the orders page is unchanged for everyone else,
 * and for a viewer who cannot sell in this store, which never asks.
 */
export function useConnectorPushStatus() {
  const refusalText = useTranslations('ConnectorRefusals');
  const errorText = useTranslations('StoreConnectionErrors');
  const syncText = useTranslations('StoreSync');
  const ui = useTranslations('useConnectorPushStatus');
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const storeState = useStoreState();
  const enabled =
    isDurableCommerceMode(getCommerceAdapterMode()) &&
    Boolean(currentUserPubky) &&
    StoreSellerGate.canSellHere(currentUserPubky, storeState);
  const scopeKey = enabled ? `${currentUserPubky ?? ''}:${marketplaceSession?.issuedAt ?? ''}` : '';
  const [overviewState, setOverviewState] = useState<ConnectorPushOverviewState>({
    scopeKey: '',
    data: null,
  });
  const overview = overviewState.scopeKey === scopeKey ? overviewState.data : null;
  const [retryingOrderId, setRetryingOrderId] = useState<string | null>(null);
  const loadStateRef = useRef<ConnectorPushLoadRefs>({
    mounted: true,
    generation: 0,
    activeScopeKey: scopeKey,
    loadInFlight: false,
    inFlightGeneration: null,
    queuedReload: false,
  });

  useEffect(() => {
    const state = loadStateRef.current;
    state.mounted = true;
    return () => {
      state.mounted = false;
    };
  }, []);

  useEffect(() => {
    const state = loadStateRef.current;
    state.generation += 1;
    state.activeScopeKey = scopeKey;
    if (!enabled || !scopeKey) {
      state.queuedReload = false;
      return;
    }
    const generation = state.generation;
    void runConnectorPushLoad(loadStateRef, setOverviewState, generation, scopeKey);
  }, [enabled, scopeKey]);

  const inFlight = overview?.pushes.some(({ push }) => push.state === 'pending' || push.state === 'sending') ?? false;

  useEffect(() => {
    if (!enabled || !inFlight || !scopeKey) return;
    let current = true;
    const generation = loadStateRef.current.generation;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const scheduleNext = () => {
      if (!current || isHidden()) return;
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        if (!current || isHidden()) return;
        void runConnectorPushLoad(loadStateRef, setOverviewState, generation, scopeKey).finally(() => {
          if (current && !isHidden()) scheduleNext();
        });
      }, POLL_MS);
    };
    const onVisibilityChange = () => {
      if (!current) return;
      if (isHidden()) {
        clearTimer();
        return;
      }
      clearTimer();
      void runConnectorPushLoad(loadStateRef, setOverviewState, generation, scopeKey).finally(() => {
        if (current && !isHidden()) scheduleNext();
      });
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    scheduleNext();
    return () => {
      current = false;
      clearTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [enabled, inFlight, scopeKey]);

  const needsAttention = overview?.pushes.filter(({ push }) => pushNeedsAction(push)) ?? [];
  const alertsWithoutPush: ConnectorAlert[] = (overview?.alerts ?? []).filter(
    (alert) =>
      !(
        alert.kind === 'push_quarantined' &&
        alert.pubkyOrderId &&
        needsAttention.some(({ push }) => push.pubkyOrderId === alert.pubkyOrderId)
      ),
  );

  const retry = async (row: OrderPushRow): Promise<boolean> => {
    setRetryingOrderId(row.push.pubkyOrderId);
    try {
      const push = await ConnectorsController.commitRetryPush(row.connection.id, row.push.pubkyOrderId);
      setOverviewState((current) =>
        current.scopeKey === scopeKey && current.data
          ? {
              scopeKey,
              data: {
                ...current.data,
                pushes: current.data.pushes.map((entry) =>
                  entry.push.id === push.id ? { connection: entry.connection, push } : entry,
                ),
              },
            }
          : current,
      );
      toast({ description: ui('sendingThisOrderToYourStoreAgain') });
      return true;
    } catch (error) {
      const reason = connectorRefusalReason(error);
      toast({
        variant: 'error',
        title: ui('couldNotRetry'),
        description:
          (reason && RETRY_REFUSALS[reason]) ?? connectorErrorMessage(error, errorText('orderNotResent'), refusalText),
      });
      return false;
    } finally {
      setRetryingOrderId(null);
    }
  };

  const dismissAlert = async (alertId: string): Promise<boolean> => {
    try {
      await ConnectorsController.commitResolveAlert(alertId);
      setOverviewState((current) =>
        current.scopeKey === scopeKey && current.data
          ? {
              scopeKey,
              data: {
                ...current.data,
                alerts: current.data.alerts.filter((alert) => alert.id !== alertId),
              },
            }
          : current,
      );
      return true;
    } catch (error) {
      toast({
        variant: 'error',
        title: ui('couldNotDismiss'),
        description: connectorErrorMessage(error, syncText('retryLater'), refusalText),
      });
      return false;
    }
  };

  return {
    visible: enabled && ((overview?.connections.length ?? 0) > 0 || (overview?.alerts.length ?? 0) > 0),
    pushes: overview?.pushes ?? [],
    needsAttention,
    alerts: alertsWithoutPush,
    retryingOrderId,
    retry,
    dismissAlert,
  };
}
