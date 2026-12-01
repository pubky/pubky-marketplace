'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getCommerceAdapterMode, getCommercePollIntervalMs, isTransactionalCommerceMode } from '@/config/commerce';
import { AUTH_EPOCH_KEY, readAuthEpoch } from '@/controllers/auth/auth-epoch';
import { captureAuthScope } from '@/controllers/auth/auth-scope';
import { CommerceController } from '@/controllers/commerce/commerce';
import { classifyCommercePollError, type CommercePollOutcome, startCommercePoller } from '@/libs/commerce/polling';
import { Logger } from '@/libs/logger/logger';
import type { MarketplaceFeedNotification } from '@/pipes/marketplaceNotification/marketplaceNotification.types';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

/**
 * Marketplace notifications for the app's GENERAL notification surface
 * (`/profile` list + header/footer badge), already normalized to the
 * redacted feed shape by the controller. Distinct from
 * `useMarketplaceNotifications`, which serves the marketplace's own
 * `/marketplace/notifications` page with raw projections and sandbox
 * preference management.
 *
 * A commerce backend failure never breaks the shared surface: errors are
 * logged and the last successful items stay rendered, exactly like a failed
 * silent refresh of the social list. Read state stays honest per mode — the
 * controller only issues `notification.mark_read` against the sandbox, and
 * durable rows never render as unread. `displayedAsUnread` freezes the
 * unread highlight for rows first seen unread in this mount, mirroring how
 * the social list freezes `lastRead`, so mark-all-read on page entry clears
 * the badge without instantly stripping the highlights the user is looking
 * at.
 */
interface FeedDisplayScope {
  readonly owner: string | null;
  readonly adapterMode: string;
  readonly authEpoch: number;
  readonly authScopeVersion: number;
}

interface ScopedFeedState {
  readonly scope: FeedDisplayScope;
  readonly items: MarketplaceFeedNotification[];
}

const EMPTY_FEED_ITEMS: MarketplaceFeedNotification[] = [];

function sameFeedDisplayScope(left: FeedDisplayScope, right: FeedDisplayScope): boolean {
  return (
    left.owner === right.owner &&
    left.adapterMode === right.adapterMode &&
    left.authEpoch === right.authEpoch &&
    left.authScopeVersion === right.authScopeVersion
  );
}

export function useMarketplaceNotificationFeed() {
  const adapterMode = getCommerceAdapterMode();
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const isLoggingOut = useAuthStore((state) => Boolean(state.isLoggingOut));
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const [authScopeVersion, setAuthScopeVersion] = useState(0);
  const authEpoch = readAuthEpoch();
  const enabled = Boolean(currentUserPubky) && !isLoggingOut && isTransactionalCommerceMode(adapterMode);
  const currentDisplayScope: FeedDisplayScope = {
    owner: currentUserPubky,
    adapterMode,
    authEpoch,
    authScopeVersion,
  };
  const [feedState, setFeedState] = useState<ScopedFeedState>(() => ({
    scope: currentDisplayScope,
    items: EMPTY_FEED_ITEMS,
  }));
  const items =
    enabled && sameFeedDisplayScope(feedState.scope, currentDisplayScope) ? feedState.items : EMPTY_FEED_ITEMS;
  // Rows that were unread when this mount first saw them keep their highlight
  // until the surface is next opened, even after mark-all-read succeeds.
  const seenUnreadScopeRef = useRef<FeedDisplayScope>(currentDisplayScope);
  const seenUnreadIdsRef = useRef<ReadonlySet<string>>(new Set());
  const generationRef = useRef(0);

  const refresh = useCallback(
    async (displayScope: FeedDisplayScope, isActive: () => boolean = () => true): Promise<CommercePollOutcome> => {
      if (!isActive()) return 'stop';
      try {
        const fetched = await CommerceController.getMarketplaceFeedNotifications();
        if (!isActive()) return 'stop';
        const seenUnread = new Set(seenUnreadIdsRef.current);
        for (const item of fetched) {
          if (item.isUnread) seenUnread.add(item.id);
        }
        seenUnreadIdsRef.current = seenUnread;
        // Empty-to-empty bails out with the same reference so accounts without
        // marketplace activity never re-render the shared surface.
        setFeedState((previous) => {
          if (
            sameFeedDisplayScope(previous.scope, displayScope) &&
            previous.items.length === 0 &&
            fetched.length === 0
          ) {
            return previous;
          }
          return {
            scope: displayScope,
            items: fetched.map((item) =>
              item.kind === 'unrecognized' || !seenUnread.has(item.id) ? item : { ...item, isUnread: true },
            ),
          };
        });
        return 'ok';
      } catch (error) {
        if (!isActive()) return 'stop';
        Logger.warn('Failed to load marketplace notifications for the general surface', { error });
        return classifyCommercePollError(error);
      }
    },
    [],
  );

  useEffect(() => {
    const generation = ++generationRef.current;
    const authScope = captureAuthScope();
    const effectDisplayScope: FeedDisplayScope = {
      owner: currentUserPubky,
      adapterMode,
      authEpoch,
      authScopeVersion,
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
    if (!sameFeedDisplayScope(seenUnreadScopeRef.current, effectDisplayScope)) {
      seenUnreadScopeRef.current = effectDisplayScope;
      seenUnreadIdsRef.current = new Set();
      setFeedState({ scope: effectDisplayScope, items: EMPTY_FEED_ITEMS });
    }
    if (!enabled) {
      seenUnreadIdsRef.current = new Set();
      setFeedState((previous) =>
        sameFeedDisplayScope(previous.scope, effectDisplayScope) && previous.items.length === 0
          ? previous
          : { scope: effectDisplayScope, items: EMPTY_FEED_ITEMS },
      );
      return cleanupListeners;
    }
    const poller = startCommercePoller({
      poll: () => refresh(effectDisplayScope, isCurrent),
      getIntervalMs: getCommercePollIntervalMs,
    });
    return () => {
      cleanupListeners();
      poller.stop();
    };
  }, [adapterMode, authEpoch, authScopeVersion, currentUserPubky, enabled, isLoggingOut, marketplaceSession, refresh]);

  /**
   * Sandbox only, enforced by the controller: the durable service has no
   * `notification.mark_read` command, so there this resolves without writing
   * anything (and without pretending to).
   */
  const markAllRead = useCallback(async () => {
    try {
      await CommerceController.markAllMarketplaceNotificationsRead();
    } catch (error) {
      Logger.warn('Failed to mark marketplace notifications read', { error });
    }
  }, []);

  return { items, markAllRead };
}
