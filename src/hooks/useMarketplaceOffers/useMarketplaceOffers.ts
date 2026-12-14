'use client';

import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import {
  type CommerceAdapterMode,
  getCommerceAdapterMode,
  getCommercePollIntervalMs,
  isTransactionalCommerceMode,
} from '@/config/commerce';
import { readAuthEpoch, subscribeAuthEpoch } from '@/controllers/auth/auth-epoch';
import { captureAuthScope } from '@/controllers/auth/auth-scope';
import { CommerceController } from '@/controllers/commerce/commerce';
import {
  type MarketplaceOfferData,
  marketplaceOfferDefaults,
  marketplaceOfferSchema,
} from '@/hooks/useMarketplaceOffer/useMarketplaceOffer.types';
import { useLocalizedFormResolver } from '@/i18n/useLocalizedFormResolver';
import { formatOrderInstant } from '@/libs/commerce/checkout-hold';
import {
  MARKETPLACE_FAILURE_MESSAGES,
  marketplaceErrorCode,
  marketplaceFailureMessage,
  marketplaceListingNotActiveMessage,
  marketplaceRegionRefusalMessage,
} from '@/libs/commerce/failure-messages';
import { classifyCommercePollError, type CommercePollOutcome, startCommercePoller } from '@/libs/commerce/polling';
import { amountInputSchemaForAsset, amountInputToMoney } from '@/libs/commerce/pricing';
import { isMarketplaceRevisionConflict } from '@/libs/commerce/transaction-commands';
import { isMarketplaceSessionRequiredError } from '@/libs/error/error.utils';
import { toast } from '@/molecules/Toaster/toast';
import type { MarketplaceOffer } from '@/services/marketplace/marketplace';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

type MarketplaceSessionValue = ReturnType<typeof useCommerceStore.getState>['marketplaceSession'];

interface OffersScope {
  readonly adapterMode: CommerceAdapterMode;
  readonly currentUserPubky: string | null;
  readonly isLoggingOut: boolean;
  readonly marketplaceSession: MarketplaceSessionValue;
  readonly authScopeVersion: number;
  readonly authEpoch: number;
}

interface ScopedOffersState {
  readonly scope: OffersScope;
  readonly offers: MarketplaceOffer[];
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly needsSession: boolean;
}

const EMPTY_OFFERS: MarketplaceOffer[] = [];

function sameOffersScope(left: OffersScope, right: OffersScope): boolean {
  return (
    left.adapterMode === right.adapterMode &&
    left.currentUserPubky === right.currentUserPubky &&
    left.isLoggingOut === right.isLoggingOut &&
    left.marketplaceSession === right.marketplaceSession &&
    left.authScopeVersion === right.authScopeVersion &&
    left.authEpoch === right.authEpoch
  );
}

function createEmptyOffersState(scope: OffersScope, isLoading: boolean): ScopedOffersState {
  return {
    scope,
    offers: EMPTY_OFFERS,
    isLoading,
    error: null,
    needsSession: false,
  };
}

const subscribeNoop = () => () => {};
const getServerAuthEpoch = () => 0;

export function useMarketplaceOffers() {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('useMarketplaceOffers');
  const locale = useLocale();
  const offerCopy = useRef({ locale, ui });
  useLayoutEffect(() => {
    offerCopy.current = { locale, ui };
  }, [locale, ui]);
  const adapterMode = useSyncExternalStore(subscribeNoop, getCommerceAdapterMode, getCommerceAdapterMode);
  const isTransactional = isTransactionalCommerceMode(adapterMode);
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const isLoggingOut = useAuthStore((state) => Boolean(state.isLoggingOut));
  // Refetch trigger: connecting a session replaces this store object, so the
  // effect below re-runs immediately instead of waiting for the next poll.
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const [authScopeVersion, setAuthScopeVersion] = useState(0);
  const authEpoch = useSyncExternalStore(subscribeAuthEpoch, readAuthEpoch, getServerAuthEpoch);
  const enabled = isTransactional && Boolean(currentUserPubky) && !isLoggingOut;
  const currentScope: OffersScope = {
    adapterMode,
    currentUserPubky,
    isLoggingOut,
    marketplaceSession,
    authScopeVersion,
    authEpoch,
  };
  const [state, setState] = useState<ScopedOffersState>(() => createEmptyOffersState(currentScope, enabled));
  const generationRef = useRef(0);
  const activeGuardRef = useRef<() => boolean>(() => false);
  const activeScopeRef = useRef<OffersScope>(currentScope);
  const form = useForm<MarketplaceOfferData>({
    resolver: useLocalizedFormResolver(marketplaceOfferSchema),
    defaultValues: marketplaceOfferDefaults,
    mode: 'onChange',
  });
  const formAuthIdentityRef = useRef({
    currentUserPubky,
    isLoggingOut,
    authScopeVersion,
    authEpoch,
  });

  useEffect(() => {
    const previous = formAuthIdentityRef.current;
    if (
      previous.currentUserPubky === currentUserPubky &&
      previous.isLoggingOut === isLoggingOut &&
      previous.authScopeVersion === authScopeVersion &&
      previous.authEpoch === authEpoch
    ) {
      return;
    }
    formAuthIdentityRef.current = { currentUserPubky, isLoggingOut, authScopeVersion, authEpoch };
    form.reset(marketplaceOfferDefaults);
  }, [authEpoch, authScopeVersion, currentUserPubky, form, isLoggingOut]);

  const refresh = async () => (await loadOffers(activeScopeRef.current, setState, activeGuardRef.current)).offers;

  useEffect(() => {
    const generation = ++generationRef.current;
    const authScope = captureAuthScope();
    const effectScope: OffersScope = {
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
    const cleanupListeners = () => {
      generationRef.current += 1;
      authScope.removeEventListener('abort', bumpScopeVersion);
    };
    activeGuardRef.current = isCurrent;
    activeScopeRef.current = effectScope;
    setState((previous) =>
      sameOffersScope(previous.scope, effectScope) &&
      previous.offers.length === 0 &&
      previous.error === null &&
      !previous.needsSession &&
      previous.isLoading === enabled
        ? previous
        : createEmptyOffersState(effectScope, enabled),
    );
    if (!enabled) {
      return cleanupListeners;
    }
    const poller = startCommercePoller({
      poll: async () => (await loadOffers(effectScope, setState, isCurrent)).outcome,
      getIntervalMs: getCommercePollIntervalMs,
    });
    return () => {
      cleanupListeners();
      poller.stop();
    };
  }, [adapterMode, authEpoch, authScopeVersion, currentUserPubky, enabled, isLoggingOut, marketplaceSession]);

  const markSessionRequired = (scope: OffersScope, isCurrent: () => boolean) => {
    if (!isCurrent()) return;
    setState((previous) => {
      const base = sameOffersScope(previous.scope, scope) ? previous : createEmptyOffersState(scope, false);
      return {
        ...base,
        scope,
        isLoading: false,
        needsSession: true,
        error: MARKETPLACE_FAILURE_MESSAGES.session,
      };
    });
  };

  const act = async (offer: MarketplaceOffer, kind: 'offer.accept' | 'offer.reject' | 'offer.withdraw') => {
    const scope = activeScopeRef.current;
    const isCurrent = activeGuardRef.current;
    try {
      const response = await CommerceController.executeMarketplaceCommand({
        version: 1,
        commandId: crypto.randomUUID(),
        aggregateId: offer.aggregateId,
        expectedRevision: offer.revision,
        issuedAt: new Date().toISOString(),
        kind,
        payload: { offerId: offer.id },
      });
      if (!response.ok) {
        if (isMarketplaceRevisionConflict(response)) {
          if (isCurrent()) await loadOffers(scope, setState, isCurrent);
          toast({
            variant: 'error',
            description: productText('thisOfferChangedSinceYouLoadedItTheLatest'),
          });
          return false;
        }
        toast({
          variant: 'error',
          description:
            marketplaceRegionRefusalMessage(response.error) ??
            marketplaceListingNotActiveMessage(response.error) ??
            marketplaceFailureMessage(response.error.code, MARKETPLACE_FAILURE_MESSAGES.offer),
        });
        return false;
      }
      const refreshed = isCurrent() ? (await loadOffers(scope, setState, isCurrent)).offers : null;
      if (kind === 'offer.accept') {
        const convertBy = refreshed?.find(({ id }) => id === offer.id)?.award?.convertBy;
        const copy = offerCopy.current;
        const closes = formatOrderInstant(convertBy, copy.locale);
        toast({ title: closes ? copy.ui('acceptedUntil', { date: closes }) : copy.ui('accepted') });
      } else if (kind === 'offer.reject') {
        toast({ title: ui('offerDeclined') });
      }
      return true;
    } catch (actionError) {
      if (isMarketplaceSessionRequiredError(actionError)) {
        // Expiry mid-action must surface the reconnect affordance, not a
        // generic failure: the surface swaps to the session-required card.
        markSessionRequired(scope, isCurrent);
        toast({ variant: 'error', description: productText('yourMarketplaceSessionExpiredReconnectAndTryAgain') });
        return false;
      }
      toast({ variant: 'error', description: productText('couldNotUpdateThisOffer') });
      return false;
    }
  };

  const counter = async (offer: MarketplaceOffer): Promise<boolean> => {
    const scope = activeScopeRef.current;
    const isCurrent = activeGuardRef.current;
    let succeeded = false;
    await form.handleSubmit(async (data) => {
      // Counters are made in the offer's own asset (bitcoin counters on
      // bitcoin offers): the record and service reject cross-asset amounts.
      const assetCheck = amountInputSchemaForAsset(offer.amount).safeParse(data.amount);
      if (!assetCheck.success) {
        form.setError('amount', { message: assetCheck.error.issues[0]?.message ?? 'Enter a valid amount.' });
        return;
      }
      try {
        const response = await CommerceController.executeMarketplaceCommand({
          version: 1,
          commandId: crypto.randomUUID(),
          aggregateId: offer.aggregateId,
          expectedRevision: offer.revision,
          issuedAt: new Date().toISOString(),
          kind: 'offer.counter',
          payload: {
            offerId: offer.id,
            amount: amountInputToMoney(data.amount, offer.amount),
            quantity: Number(data.quantity),
            expiresInSeconds: 24 * 60 * 60,
            message: data.message,
          },
        });
        if (!response.ok) {
          if (isMarketplaceRevisionConflict(response)) {
            if (isCurrent()) await loadOffers(scope, setState, isCurrent);
            toast({
              variant: 'error',
              description: productText('thisOfferChangedSinceYouLoadedItTheLatest'),
            });
            return;
          }
          toast({
            variant: 'error',
            description:
              marketplaceRegionRefusalMessage(response.error) ??
              marketplaceListingNotActiveMessage(response.error) ??
              marketplaceFailureMessage(response.error.code, MARKETPLACE_FAILURE_MESSAGES.counterOffer),
          });
          return;
        }
        succeeded = true;
        if (isCurrent()) {
          form.reset(marketplaceOfferDefaults);
          await loadOffers(scope, setState, isCurrent);
        }
      } catch (actionError) {
        if (isMarketplaceSessionRequiredError(actionError)) {
          markSessionRequired(scope, isCurrent);
          toast({ variant: 'error', description: productText('yourMarketplaceSessionExpiredReconnectAndTryAgain') });
          return;
        }
        toast({ variant: 'error', description: productText('couldNotSendThisCounteroffer') });
      }
    })();
    return succeeded;
  };

  const isScopeCurrent = enabled && sameOffersScope(state.scope, currentScope);
  return {
    offers: isScopeCurrent ? state.offers : EMPTY_OFFERS,
    isLoading: isScopeCurrent ? state.isLoading : enabled,
    error: isScopeCurrent ? state.error : null,
    needsSession: isScopeCurrent ? state.needsSession : false,
    form,
    refresh,
    act,
    counter,
  };
}

async function loadOffers(
  scope: OffersScope,
  setState: Dispatch<SetStateAction<ScopedOffersState>>,
  isActive: () => boolean,
): Promise<{ offers: MarketplaceOffer[] | null; outcome: CommercePollOutcome }> {
  if (!scope.currentUserPubky || scope.isLoggingOut || !isTransactionalCommerceMode(scope.adapterMode) || !isActive()) {
    return { offers: null, outcome: 'stop' };
  }
  try {
    const loaded = await CommerceController.getMarketplaceOffers();
    if (!isActive()) return { offers: null, outcome: 'stop' };
    setState({
      scope,
      offers: loaded,
      isLoading: false,
      error: null,
      needsSession: false,
    });
    return { offers: loaded, outcome: 'ok' };
  } catch (loadError) {
    if (!isActive()) return { offers: null, outcome: 'stop' };
    // A missing/expired marketplace session is not a dead end: flag it so the
    // surface renders the session-connect affordance with static guidance.
    const needsSession = isMarketplaceSessionRequiredError(loadError);
    const error = marketplaceFailureMessage(
      marketplaceErrorCode(loadError),
      MARKETPLACE_FAILURE_MESSAGES.offersUnavailable,
      loadError,
    );
    setState((previous) => {
      const base = sameOffersScope(previous.scope, scope) ? previous : createEmptyOffersState(scope, false);
      return {
        ...base,
        scope,
        isLoading: false,
        needsSession,
        error,
      };
    });
    return { offers: null, outcome: classifyCommercePollError(loadError) };
  } finally {
    if (isActive()) {
      setState((previous) =>
        sameOffersScope(previous.scope, scope)
          ? previous.isLoading
            ? { ...previous, isLoading: false }
            : previous
          : createEmptyOffersState(scope, false),
      );
    }
  }
}
