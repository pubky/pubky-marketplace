'use client';

import { useEffect, useRef, useState } from 'react';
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
  const enabled =
    isDurableCommerceMode(getCommerceAdapterMode()) &&
    Boolean(currentUserPubky) &&
    StoreSellerGate.canSellHere(currentUserPubky);
  const scopeKey = enabled ? `${currentUserPubky ?? ''}:${marketplaceSession?.issuedAt ?? ''}` : '';
  const [overviewState, setOverviewState] = useState<{ scopeKey: string; data: StorePushOverview | null }>({
    scopeKey: '',
    data: null,
  });
  const overview = overviewState.scopeKey === scopeKey ? overviewState.data : null;
  const [retryingOrderId, setRetryingOrderId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const activeScopeKeyRef = useRef(scopeKey);
  const loadInFlightRef = useRef(false);
  const inFlightGenerationRef = useRef<number | null>(null);
  const queuedReloadRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = async (generation: number, targetScopeKey: string) => {
    if (!targetScopeKey) return;
    if (Date.now() < connectorsUnavailableUntil) {
      if (mountedRef.current && generation === generationRef.current && activeScopeKeyRef.current === targetScopeKey) {
        setOverviewState({ scopeKey: targetScopeKey, data: null });
      }
      return;
    }
    if (loadInFlightRef.current) {
      // A newer account/session generation must run once the superseded fetch settles;
      // duplicate ticks for the same generation stay deduplicated.
      if (generation !== inFlightGenerationRef.current) {
        queuedReloadRef.current = true;
      }
      return;
    }
    loadInFlightRef.current = true;
    inFlightGenerationRef.current = generation;
    queuedReloadRef.current = false;
    try {
      const next = await ConnectorsController.fetchPushOverview();
      if (mountedRef.current && generation === generationRef.current && activeScopeKeyRef.current === targetScopeKey) {
        setOverviewState({ scopeKey: targetScopeKey, data: next });
      }
    } catch (error) {
      if (isConnectorsUnavailableError(error)) connectorsUnavailableUntil = Date.now() + UNAVAILABLE_MEMO_MS;
      if (mountedRef.current && generation === generationRef.current && activeScopeKeyRef.current === targetScopeKey) {
        setOverviewState({ scopeKey: targetScopeKey, data: null });
      }
    } finally {
      loadInFlightRef.current = false;
      inFlightGenerationRef.current = null;
      if (mountedRef.current && queuedReloadRef.current && activeScopeKeyRef.current !== '') {
        queuedReloadRef.current = false;
        void load(generationRef.current, activeScopeKeyRef.current);
      }
    }
  };

  useEffect(() => {
    generationRef.current += 1;
    activeScopeKeyRef.current = scopeKey;
    if (!enabled || !scopeKey) {
      queuedReloadRef.current = false;
      return;
    }
    const generation = generationRef.current;
    void load(generation, scopeKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, scopeKey]);

  const inFlight = overview?.pushes.some(({ push }) => push.state === 'pending' || push.state === 'sending') ?? false;

  useEffect(() => {
    if (!enabled || !inFlight || !scopeKey) return;
    let current = true;
    const generation = generationRef.current;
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
        void load(generation, scopeKey).finally(() => {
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
      void load(generation, scopeKey).finally(() => {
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
