'use client';

import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  getCommerceAdapterMode,
  getCommercePollIntervalMs,
  isDurableCommerceMode,
  isTransactionalCommerceMode,
} from '@/config/commerce';
import { readAuthEpoch, subscribeAuthEpoch } from '@/controllers/auth/auth-epoch';
import { captureAuthScope } from '@/controllers/auth/auth-scope';
import { CommerceController } from '@/controllers/commerce/commerce';
import { MARKETPLACE_FAILURE_MESSAGES } from '@/libs/commerce/failure-messages';
import {
  classifyCommercePollError,
  type CommercePoller,
  type CommercePollOutcome,
  startCommercePoller,
} from '@/libs/commerce/polling';
import { buildMarketplaceListingAggregateId, isListingDeletedResponse } from '@/libs/commerce/transaction-commands';
import { isMarketplaceSessionRequiredError } from '@/libs/error/error.utils';
import { Logger } from '@/libs/logger/logger';
import type { MarketplaceListingProjection } from '@/services/marketplace/marketplace';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

/** Maximum immediate automatic `listing.sync` attempts before entering cooldown. */
export const MAX_LISTING_SYNC_ATTEMPTS = 2;

/**
 * Cooldown before retrying `listing.sync` after exhausting the initial burst
 * on transient failures, so buyers recover once the service heals without
 * spamming `listing.sync` on every poll tick.
 */
export const LISTING_SYNC_COOLDOWN_MS = 120_000;

interface ListingSyncBudget {
  attempts: number;
  cooldownUntilMs: number;
  removed: boolean;
}

type MarketplaceSessionValue = ReturnType<typeof useCommerceStore.getState>['marketplaceSession'];

interface ProjectionScope {
  readonly adapterMode: string;
  readonly currentUserPubky: string | null;
  readonly isLoggingOut: boolean;
  readonly isRestoringSession: boolean;
  readonly isRestoringMarketplaceSession: boolean;
  readonly marketplaceSession: MarketplaceSessionValue;
  readonly sellerPubky: string;
  readonly listingId: string;
  readonly authScopeVersion: number;
  readonly authEpoch: number;
}

interface ScopedProjectionState {
  readonly scope: ProjectionScope;
  readonly projection: MarketplaceListingProjection | null;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly needsSession: boolean;
  readonly listingRemoved: boolean;
}

function sameProjectionScope(left: ProjectionScope, right: ProjectionScope): boolean {
  return (
    left.adapterMode === right.adapterMode &&
    left.currentUserPubky === right.currentUserPubky &&
    left.isLoggingOut === right.isLoggingOut &&
    left.isRestoringSession === right.isRestoringSession &&
    left.isRestoringMarketplaceSession === right.isRestoringMarketplaceSession &&
    left.marketplaceSession === right.marketplaceSession &&
    left.sellerPubky === right.sellerPubky &&
    left.listingId === right.listingId &&
    left.authScopeVersion === right.authScopeVersion &&
    left.authEpoch === right.authEpoch
  );
}

function createEmptyProjectionState(scope: ProjectionScope, isLoading: boolean): ScopedProjectionState {
  return {
    scope,
    projection: null,
    isLoading,
    error: null,
    needsSession: false,
    listingRemoved: false,
  };
}

const subscribeNoop = () => () => {};
const getServerAuthEpoch = () => 0;

/**
 * Polls the listing/inventory projection from whichever transactional backend
 * the mode selects (sandbox or durable transaction service). The projection's
 * `serverRevision` is what bid/offer/checkout commands send as
 * `expected_revision`, so interactive flows are only enabled while this read
 * works. Failures surface as `error` — including the durable service's
 * session requirement, which carries its own guidance.
 */
export function useMarketplaceProjection(sellerPubky: string, listingId: string) {
  const adapterMode = useSyncExternalStore(subscribeNoop, getCommerceAdapterMode, getCommerceAdapterMode);
  const isTransactional = isTransactionalCommerceMode(adapterMode);
  const isDurable = isDurableCommerceMode(adapterMode);
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const isLoggingOut = useAuthStore((state) => state.isLoggingOut);
  const isRestoringSession = useAuthStore((state) => state.isRestoringSession);
  // Refetch trigger: connecting a session replaces this store object, so the
  // effect below re-runs immediately instead of waiting for the next poll.
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const isRestoringMarketplaceSession = useCommerceStore((state) => state.isRestoringMarketplaceSession);
  const sessionRestoring = isRestoringSession || (isDurable && isRestoringMarketplaceSession);
  const [authScopeVersion, setAuthScopeVersion] = useState(0);
  const authEpoch = useSyncExternalStore(subscribeAuthEpoch, readAuthEpoch, getServerAuthEpoch);
  const currentScope: ProjectionScope = {
    adapterMode,
    currentUserPubky,
    isLoggingOut,
    isRestoringSession,
    isRestoringMarketplaceSession,
    marketplaceSession,
    sellerPubky,
    listingId,
    authScopeVersion,
    authEpoch,
  };
  const [state, setState] = useState<ScopedProjectionState>(() =>
    createEmptyProjectionState(currentScope, isTransactional && !isLoggingOut),
  );
  const generationRef = useRef(0);
  const syncBudgetRef = useRef<ListingSyncBudget>({ attempts: 0, cooldownUntilMs: 0, removed: false });
  const pollerRef = useRef<CommercePoller | null>(null);
  const activeGuardRef = useRef<() => boolean>(() => false);
  const activeScopeRef = useRef<ProjectionScope>(currentScope);

  const refresh = () => {
    if (
      useCommerceStore.getState().marketplaceSession !== activeScopeRef.current.marketplaceSession ||
      useAuthStore.getState().currentUserPubky !== activeScopeRef.current.currentUserPubky
    ) {
      // A session or account change is already queued in the store; the scope
      // effect will mount a fresh poller and read once without discarding any
      // in-flight response.
      return;
    }
    syncBudgetRef.current = { attempts: 0, cooldownUntilMs: 0, removed: false };
    const willLoadNow = !pollerRef.current || typeof document === 'undefined' || document.visibilityState !== 'hidden';
    if (willLoadNow) {
      setState((previous) =>
        sameProjectionScope(previous.scope, activeScopeRef.current) && previous.needsSession
          ? { ...previous, isLoading: true, needsSession: false, error: null, projection: null }
          : previous,
      );
    }
    if (pollerRef.current) {
      pollerRef.current.restart();
      return;
    }
    const isCurrent = activeGuardRef.current;
    void loadProjection(sellerPubky, listingId, activeScopeRef.current, syncBudgetRef, setState, isCurrent);
  };

  useEffect(() => {
    const generation = ++generationRef.current;
    const authScope = captureAuthScope();
    const effectScope: ProjectionScope = {
      adapterMode,
      currentUserPubky,
      isLoggingOut,
      isRestoringSession,
      isRestoringMarketplaceSession,
      marketplaceSession,
      sellerPubky,
      listingId,
      authScopeVersion,
      authEpoch,
    };
    const isCurrent = () =>
      generationRef.current === generation &&
      !authScope.aborted &&
      readAuthEpoch() === authEpoch &&
      !useAuthStore.getState().isLoggingOut &&
      !useAuthStore.getState().isRestoringSession &&
      !(isDurable && useCommerceStore.getState().isRestoringMarketplaceSession) &&
      useAuthStore.getState().currentUserPubky === currentUserPubky &&
      useCommerceStore.getState().marketplaceSession === marketplaceSession &&
      getCommerceAdapterMode() === adapterMode;
    const bumpScopeVersion = () => setAuthScopeVersion((version) => version + 1);
    authScope.addEventListener('abort', bumpScopeVersion, { once: true });
    const cleanupListeners = () => {
      generationRef.current += 1;
      authScope.removeEventListener('abort', bumpScopeVersion);
    };
    syncBudgetRef.current = { attempts: 0, cooldownUntilMs: 0, removed: false };
    activeGuardRef.current = isCurrent;
    activeScopeRef.current = effectScope;
    const nextIsLoading = isTransactional && !isLoggingOut;
    setState((previous) =>
      sameProjectionScope(previous.scope, effectScope) &&
      previous.projection === null &&
      previous.error === null &&
      !previous.needsSession &&
      !previous.listingRemoved &&
      previous.isLoading === nextIsLoading
        ? previous
        : createEmptyProjectionState(effectScope, nextIsLoading),
    );
    if (!nextIsLoading || sessionRestoring) {
      return cleanupListeners;
    }
    const poller = startCommercePoller({
      poll: () => loadProjection(sellerPubky, listingId, effectScope, syncBudgetRef, setState, isCurrent),
      getIntervalMs: getCommercePollIntervalMs,
      refetchOnFocus: true,
    });
    pollerRef.current = poller;
    return () => {
      cleanupListeners();
      poller.stop();
      if (pollerRef.current === poller) pollerRef.current = null;
    };
  }, [
    adapterMode,
    authEpoch,
    authScopeVersion,
    currentUserPubky,
    isDurable,
    isLoggingOut,
    isRestoringMarketplaceSession,
    isRestoringSession,
    isTransactional,
    listingId,
    sellerPubky,
    sessionRestoring,
    marketplaceSession,
  ]);

  const isScopeCurrent = isTransactional && !isLoggingOut && sameProjectionScope(state.scope, currentScope);
  return {
    projection: isScopeCurrent ? state.projection : null,
    isLoading: isScopeCurrent ? state.isLoading : isTransactional && !isLoggingOut,
    error: isScopeCurrent ? state.error : null,
    needsSession: isScopeCurrent ? state.needsSession : false,
    listingRemoved: isScopeCurrent ? state.listingRemoved : false,
    refresh,
  };
}

async function loadProjection(
  sellerPubky: string,
  listingId: string,
  scope: ProjectionScope,
  syncBudgetRef: RefObject<ListingSyncBudget>,
  setState: Dispatch<SetStateAction<ScopedProjectionState>>,
  isCurrent: () => boolean,
): Promise<CommercePollOutcome> {
  const tickBudget = syncBudgetRef.current;
  const isActiveTick = () => isCurrent() && syncBudgetRef.current === tickBudget;
  if (!isActiveTick() || !isTransactionalCommerceMode(getCommerceAdapterMode())) return 'stop';
  try {
    let next = await CommerceController.getMarketplaceListingProjection(sellerPubky, listingId);
    if (!isActiveTick()) return 'stop';
    let removed = tickBudget.removed;
    // An unregistered listing is healable by ANY signed-in user: the service
    // fetches the canonical seller-signed record from the homeserver itself
    // (`listing.sync`). Immediate retries are bounded, then enter a cooldown
    // so transient failures recover once the service heals without amplifying
    // into repeated sync loops every tick.
    if (!next && isDurableCommerceMode(getCommerceAdapterMode()) && !tickBudget.removed) {
      const canSync =
        tickBudget.attempts < MAX_LISTING_SYNC_ATTEMPTS ||
        (tickBudget.cooldownUntilMs > 0 && Date.now() >= tickBudget.cooldownUntilMs);
      if (canSync) {
        tickBudget.attempts += 1;
        ({ projection: next, removed } = await syncThenReread(sellerPubky, listingId, isActiveTick));
        if (!isActiveTick()) return 'stop';
        if (removed) {
          tickBudget.removed = true;
        } else if (!next && tickBudget.attempts >= MAX_LISTING_SYNC_ATTEMPTS) {
          tickBudget.cooldownUntilMs = Date.now() + LISTING_SYNC_COOLDOWN_MS;
        }
      }
    }
    if (!isActiveTick()) return 'stop';
    setState((previous) => {
      const base = sameProjectionScope(previous.scope, scope) ? previous : createEmptyProjectionState(scope, true);
      return { ...base, scope, projection: next };
    });
    if (next) {
      tickBudget.attempts = 0;
      tickBudget.cooldownUntilMs = 0;
      tickBudget.removed = false;
      await cacheProjection(next);
      if (!isActiveTick()) return 'stop';
    }
    setState({
      scope,
      projection: next,
      isLoading: false,
      error: next
        ? null
        : removed
          ? MARKETPLACE_FAILURE_MESSAGES.listingRemoved
          : MARKETPLACE_FAILURE_MESSAGES.claimListingUnavailable,
      needsSession: false,
      listingRemoved: removed && !next,
    });
    if (removed && !next) return 'stop';
    if (!next && tickBudget.attempts >= MAX_LISTING_SYNC_ATTEMPTS) return 'retryable_error';
    return 'ok';
  } catch (loadError) {
    if (!isActiveTick()) return 'stop';
    // A missing/expired marketplace session is not a dead end: flag it so the
    // listing surface renders the session-connect affordance.
    const needsSession = isMarketplaceSessionRequiredError(loadError);
    const error =
      loadError instanceof Error && loadError.name === 'AppError'
        ? loadError.message
        : 'Transaction service is unavailable.';
    setState((previous) => {
      const base = sameProjectionScope(previous.scope, scope) ? previous : createEmptyProjectionState(scope, false);
      return {
        ...base,
        scope,
        isLoading: false,
        needsSession,
        error,
      };
    });
    return classifyCommercePollError(loadError);
  } finally {
    if (isActiveTick()) {
      setState((previous) =>
        sameProjectionScope(previous.scope, scope)
          ? previous.isLoading
            ? { ...previous, isLoading: false }
            : previous
          : createEmptyProjectionState(scope, false),
      );
    }
  }
}

export async function cacheProjection(projection: MarketplaceListingProjection): Promise<void> {
  const aggregate = projection.aggregateId.slice('listing:'.length);
  if (aggregate.length < 54 || aggregate[52] !== '_') return;
  const sellerPubky = aggregate.slice(0, 52);
  const listingId = aggregate.slice(53);
  if (!sellerPubky || !listingId) return;
  await CommerceController.cacheMarketplaceListingProjection({
    id: `${sellerPubky}:${listingId}`,
    seller_id: sellerPubky,
    listing_id: listingId,
    listing_revision: projection.listingRevision,
    content_hash: projection.contentHash,
    server_revision: projection.serverRevision,
    state: projection.state,
    available_quantity: projection.availableQuantity,
    ...(projection.madeToOrder ? { made_to_order: true } : {}),
    current_price: projection.auction?.currentPrice ?? projection.unitPrice,
    auction_state:
      projection.auction?.status === 'scheduled' ||
      projection.auction?.status === 'active' ||
      projection.auction?.status === 'sold' ||
      projection.auction?.status === 'unsold' ||
      projection.auction?.status === 'cancelled'
        ? projection.auction.status
        : null,
    bid_count: projection.auction?.bidCount ?? 0,
    sync_status: 'synced',
    synced_at: Date.now(),
  });
}

/**
 * One `listing.sync` attempt followed by one projection re-read. A failed
 * sync is logged with its code and falls back to the caller's "not available
 * for checkout right now" copy; the next poll cycle retries. A refusal is not
 * proof the listing is gone: the service reads one homeserver, so a seller
 * hosted elsewhere is refused NOT_FOUND while their record is live. Only a
 * sync that reports the seller deleted the listing sets `removed`.
 */
async function syncThenReread(
  sellerPubky: string,
  listingId: string,
  isCurrent: () => boolean,
): Promise<{ projection: MarketplaceListingProjection | null; removed: boolean }> {
  try {
    const response = await CommerceController.syncListingRegistration(sellerPubky, listingId);
    if (!isCurrent()) return { projection: null, removed: false };
    if (!response.ok) {
      Logger.warn('Listing sync was refused', { code: response.error.code, listingId });
      return { projection: null, removed: false };
    }
    if (isListingDeletedResponse(response, buildMarketplaceListingAggregateId(sellerPubky, listingId))) {
      return { projection: null, removed: true };
    }
    return {
      projection: await CommerceController.getMarketplaceListingProjection(sellerPubky, listingId),
      removed: false,
    };
  } catch (error) {
    if (isCurrent()) Logger.warn('Listing sync failed', { error, listingId });
    return { projection: null, removed: false };
  }
}
