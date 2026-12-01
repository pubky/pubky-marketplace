'use client';

import { useEffect, useRef, useState } from 'react';
import { getCommerceAdapterMode, getCommercePollIntervalMs, isTransactionalCommerceMode } from '@/config/commerce';
import { AUTH_EPOCH_KEY, readAuthEpoch } from '@/controllers/auth/auth-epoch';
import { captureAuthScope } from '@/controllers/auth/auth-scope';
import { CommerceController } from '@/controllers/commerce/commerce';
import {
  MARKETPLACE_FAILURE_MESSAGES,
  marketplaceErrorCode,
  marketplaceFailureMessage,
} from '@/libs/commerce/failure-messages';
import { classifyCommercePollError, type CommercePollOutcome, startCommercePoller } from '@/libs/commerce/polling';
import { isMarketplaceSessionRequiredError } from '@/libs/error/error.utils';
import { toast } from '@/molecules/Toaster/toast';
import type {
  MarketplaceNotificationEntry,
  MarketplaceNotificationPreferences,
} from '@/services/marketplace/marketplace';
import { isRecognizedMarketplaceNotification } from '@/services/marketplace/marketplace-projections';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

type MarketplaceSessionValue = ReturnType<typeof useCommerceStore.getState>['marketplaceSession'];

interface NotificationsScope {
  readonly adapterMode: string;
  readonly currentUserPubky: string | null;
  readonly isLoggingOut: boolean;
  readonly marketplaceSession: MarketplaceSessionValue;
  readonly authScopeVersion: number;
  readonly authEpoch: number;
}

interface ScopedNotificationsState {
  readonly scope: NotificationsScope;
  readonly notifications: MarketplaceNotificationEntry[];
  readonly preferences: MarketplaceNotificationPreferences | null;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly needsSession: boolean;
}

const EMPTY_NOTIFICATIONS: MarketplaceNotificationEntry[] = [];

function sameNotificationsScope(left: NotificationsScope, right: NotificationsScope): boolean {
  return (
    left.adapterMode === right.adapterMode &&
    left.currentUserPubky === right.currentUserPubky &&
    left.isLoggingOut === right.isLoggingOut &&
    left.marketplaceSession === right.marketplaceSession &&
    left.authScopeVersion === right.authScopeVersion &&
    left.authEpoch === right.authEpoch
  );
}

function createEmptyNotificationsState(scope: NotificationsScope, isLoading: boolean): ScopedNotificationsState {
  return {
    scope,
    notifications: EMPTY_NOTIFICATIONS,
    preferences: null,
    isLoading,
    error: null,
    needsSession: false,
  };
}

/**
 * Commerce notifications from whichever transactional backend the mode
 * selects. Read state and preferences are SANDBOX-ONLY and stay that way
 * honestly: the durable service delivers notifications as immutable outbox
 * rows with no `revision`, no `notification.mark_read` command, and no
 * preference tables at all — so in `transaction-service` mode this hook
 * never fetches preferences and refuses to mark anything read, and the UI
 * must not pretend otherwise.
 */
export function useMarketplaceNotifications() {
  const adapterMode = getCommerceAdapterMode();
  const isTransactional = isTransactionalCommerceMode(adapterMode);
  const canMarkRead = adapterMode === 'sandbox';
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const isLoggingOut = useAuthStore((state) => Boolean(state.isLoggingOut));
  // Refetch trigger: connecting a session replaces this store object, so the
  // effect below re-runs immediately instead of waiting for the next poll.
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const [authScopeVersion, setAuthScopeVersion] = useState(0);
  const authEpoch = readAuthEpoch();
  const enabled = isTransactional && Boolean(currentUserPubky) && !isLoggingOut;
  const currentScope: NotificationsScope = {
    adapterMode,
    currentUserPubky,
    isLoggingOut,
    marketplaceSession,
    authScopeVersion,
    authEpoch,
  };
  const [state, setState] = useState<ScopedNotificationsState>(() =>
    createEmptyNotificationsState(currentScope, enabled),
  );
  const generationRef = useRef(0);
  const activeGuardRef = useRef<() => boolean>(() => false);
  const activeScopeRef = useRef<NotificationsScope>(currentScope);

  useEffect(() => {
    const generation = ++generationRef.current;
    const authScope = captureAuthScope();
    const effectScope: NotificationsScope = {
      adapterMode,
      currentUserPubky,
      isLoggingOut,
      marketplaceSession,
      authScopeVersion,
      authEpoch,
    };
    const isCurrent = () =>
      generationRef.current === generation &&
      !authScope.aborted &&
      readAuthEpoch() === authEpoch &&
      !useAuthStore.getState().isLoggingOut &&
      useAuthStore.getState().currentUserPubky === currentUserPubky &&
      useCommerceStore.getState().marketplaceSession === marketplaceSession &&
      getCommerceAdapterMode() === adapterMode;
    const bumpScopeVersion = () => setAuthScopeVersion((version) => version + 1);
    authScope.addEventListener('abort', bumpScopeVersion, { once: true });
    const onStorage = (event: StorageEvent) => {
      if (event.key === AUTH_EPOCH_KEY || event.key === null) {
        bumpScopeVersion();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', onStorage);
    }
    const cleanupListeners = () => {
      generationRef.current += 1;
      authScope.removeEventListener('abort', bumpScopeVersion);
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage);
      }
    };
    activeGuardRef.current = isCurrent;
    activeScopeRef.current = effectScope;
    setState((previous) =>
      sameNotificationsScope(previous.scope, effectScope) &&
      previous.notifications.length === 0 &&
      previous.preferences === null &&
      previous.error === null &&
      !previous.needsSession &&
      previous.isLoading === enabled
        ? previous
        : createEmptyNotificationsState(effectScope, enabled),
    );
    if (!enabled) {
      return cleanupListeners;
    }
    const refresh = async (): Promise<CommercePollOutcome> => {
      if (!isCurrent()) return 'stop';
      try {
        const [next, nextPreferences] = await Promise.all([
          CommerceController.getMarketplaceNotifications(),
          canMarkRead ? CommerceController.getMarketplaceNotificationPreferences() : Promise.resolve(null),
        ]);
        if (!isCurrent()) return 'stop';
        setState({
          scope: effectScope,
          notifications: next,
          preferences: nextPreferences,
          isLoading: false,
          error: null,
          needsSession: false,
        });
        return 'ok';
      } catch (loadError) {
        if (!isCurrent()) return 'stop';
        // A missing/expired marketplace session is not a dead end: flag it
        // so the surface renders the session-connect affordance.
        const needsSession = isMarketplaceSessionRequiredError(loadError);
        const error = marketplaceFailureMessage(
          marketplaceErrorCode(loadError),
          MARKETPLACE_FAILURE_MESSAGES.notificationsUnavailable,
        );
        setState((previous) => {
          const base = sameNotificationsScope(previous.scope, effectScope)
            ? previous
            : createEmptyNotificationsState(effectScope, false);
          return {
            ...base,
            scope: effectScope,
            isLoading: false,
            needsSession,
            error,
          };
        });
        return classifyCommercePollError(loadError);
      } finally {
        if (isCurrent()) {
          setState((previous) =>
            sameNotificationsScope(previous.scope, effectScope)
              ? previous.isLoading
                ? { ...previous, isLoading: false }
                : previous
              : createEmptyNotificationsState(effectScope, false),
          );
        }
      }
    };
    const poller = startCommercePoller({
      poll: refresh,
      getIntervalMs: getCommercePollIntervalMs,
    });
    return () => {
      cleanupListeners();
      poller.stop();
    };
  }, [
    adapterMode,
    authEpoch,
    authScopeVersion,
    canMarkRead,
    currentUserPubky,
    enabled,
    isLoggingOut,
    marketplaceSession,
  ]);

  const isScopeCurrent = enabled && sameNotificationsScope(state.scope, currentScope);
  const notifications = isScopeCurrent ? state.notifications : EMPTY_NOTIFICATIONS;
  const preferences = isScopeCurrent ? state.preferences : null;
  const isLoading = isScopeCurrent ? state.isLoading : enabled;
  const error = isScopeCurrent ? state.error : null;
  const needsSession = isScopeCurrent ? state.needsSession : false;

  const markAllRead = async () => {
    // Re-checked at call time: `notification.mark_read` does not exist on the
    // durable service (delivered notifications are immutable outbox rows).
    if (getCommerceAdapterMode() !== 'sandbox') {
      toast({ variant: 'error', description: MARKETPLACE_FAILURE_MESSAGES.notificationsReadUnavailable });
      return;
    }
    const scope = activeScopeRef.current;
    const isCurrent = activeGuardRef.current;
    const unread = notifications.filter(isRecognizedMarketplaceNotification).filter(({ readAt }) => !readAt);
    try {
      const results = await Promise.all(
        unread.map((notification) =>
          CommerceController.executeMarketplaceCommand({
            version: 1,
            commandId: crypto.randomUUID(),
            aggregateId: `notification:${notification.id}`,
            expectedRevision: notification.revision,
            issuedAt: new Date().toISOString(),
            kind: 'notification.mark_read',
            payload: { notificationId: notification.id },
          }),
        ),
      );
      const failed = results.find((result) => !result.ok);
      if (failed && !failed.ok) {
        toast({
          variant: 'error',
          description: marketplaceFailureMessage(failed.error.code, MARKETPLACE_FAILURE_MESSAGES.notifications),
        });
        return;
      }
      if (!isCurrent()) return;
      setState((previous) => {
        if (!sameNotificationsScope(previous.scope, scope)) return previous;
        return {
          ...previous,
          notifications: previous.notifications.map((notification) =>
            !isRecognizedMarketplaceNotification(notification) || notification.readAt
              ? notification
              : {
                  ...notification,
                  ...(notification.revision === undefined ? {} : { revision: notification.revision + 1 }),
                  readAt: new Date().toISOString(),
                },
          ),
        };
      });
    } catch {
      toast({ variant: 'error', description: MARKETPLACE_FAILURE_MESSAGES.notificationsReadFailed });
    }
  };

  const updatePreferences = async (
    changes: Pick<MarketplaceNotificationPreferences, 'messages' | 'offers' | 'bids' | 'auctions'>,
  ) => {
    if (!enabled || !currentUserPubky || !preferences) return false;
    // Re-checked at call time: `notification.preferences.update` has no
    // durable counterpart — preference tables do not exist on the service.
    if (getCommerceAdapterMode() !== 'sandbox') {
      toast({
        variant: 'error',
        description: MARKETPLACE_FAILURE_MESSAGES.notificationPreferencesUnavailable,
      });
      return false;
    }
    const scope = activeScopeRef.current;
    const isCurrent = activeGuardRef.current;
    const currentPreferences = preferences;
    try {
      const response = await CommerceController.executeMarketplaceCommand({
        version: 1,
        commandId: crypto.randomUUID(),
        aggregateId: `notification_preferences:${currentUserPubky}`,
        expectedRevision: currentPreferences.revision,
        issuedAt: new Date().toISOString(),
        kind: 'notification.preferences.update',
        payload: changes,
      });
      if (!response.ok) {
        toast({
          variant: 'error',
          description: marketplaceFailureMessage(response.error.code, MARKETPLACE_FAILURE_MESSAGES.notifications),
        });
        return false;
      }
      if (!isCurrent()) return false;
      setState((previous) => {
        if (!sameNotificationsScope(previous.scope, scope)) return previous;
        return {
          ...previous,
          preferences: {
            ...currentPreferences,
            ...changes,
            revision: currentPreferences.revision + 1,
            updatedAt: new Date().toISOString(),
          },
        };
      });
      return true;
    } catch {
      toast({ variant: 'error', description: MARKETPLACE_FAILURE_MESSAGES.notificationPreferencesFailed });
      return false;
    }
  };

  return {
    notifications,
    preferences,
    unreadCount: notifications.filter(
      (notification) => isRecognizedMarketplaceNotification(notification) && !notification.readAt,
    ).length,
    isLoading,
    error,
    needsSession,
    canMarkRead,
    markAllRead,
    updatePreferences,
  };
}
