'use client';

import { type Dispatch, type SetStateAction, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { getCommercePollIntervalMs } from '@/config/commerce';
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
import { amountInputSchemaForAsset, amountInputToMoney } from '@/libs/commerce/pricing';
import { isMarketplaceRevisionConflict } from '@/libs/commerce/transaction-commands';
import { isMarketplaceSessionRequiredError } from '@/libs/error/error.utils';
import { toast } from '@/molecules/Toaster/toast';
import type { MarketplaceOffer } from '@/services/marketplace/marketplace';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

export function useMarketplaceOffers() {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('useMarketplaceOffers');
  const locale = useLocale();
  const offerCopy = useRef({ locale, ui });
  useLayoutEffect(() => {
    offerCopy.current = { locale, ui };
  }, [locale, ui]);
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  // Refetch trigger: connecting a session replaces this store object, so the
  // effect below re-runs immediately instead of waiting for the next poll.
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const [offers, setOffers] = useState<MarketplaceOffer[]>([]);
  const [isLoading, setIsLoading] = useState(Boolean(currentUserPubky));
  const [error, setError] = useState<string | null>(null);
  const [needsSession, setNeedsSession] = useState(false);
  const form = useForm<MarketplaceOfferData>({
    resolver: useLocalizedFormResolver(marketplaceOfferSchema),
    defaultValues: marketplaceOfferDefaults,
    mode: 'onChange',
  });

  const refresh = () => loadOffers(currentUserPubky, setOffers, setIsLoading, setError, setNeedsSession);

  useEffect(() => {
    if (!currentUserPubky) {
      setIsLoading(false);
      return;
    }
    let active = true;
    void loadOffers(currentUserPubky, setOffers, setIsLoading, setError, setNeedsSession);
    const timer = window.setInterval(() => {
      if (active) void loadOffers(currentUserPubky, setOffers, setIsLoading, setError, setNeedsSession);
    }, getCommercePollIntervalMs());
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [currentUserPubky, marketplaceSession]);

  const act = async (offer: MarketplaceOffer, kind: 'offer.accept' | 'offer.reject' | 'offer.withdraw') => {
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
          await refresh();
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
      const refreshed = await refresh();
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
        setNeedsSession(true);
        setError(MARKETPLACE_FAILURE_MESSAGES.session);
        toast({ variant: 'error', description: productText('yourMarketplaceSessionExpiredReconnectAndTryAgain') });
        return false;
      }
      toast({ variant: 'error', description: productText('couldNotUpdateThisOffer') });
      return false;
    }
  };

  const counter = async (offer: MarketplaceOffer): Promise<boolean> => {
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
            await refresh();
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
        form.reset(marketplaceOfferDefaults);
        await refresh();
      } catch (actionError) {
        if (isMarketplaceSessionRequiredError(actionError)) {
          setNeedsSession(true);
          setError(MARKETPLACE_FAILURE_MESSAGES.session);
          toast({ variant: 'error', description: productText('yourMarketplaceSessionExpiredReconnectAndTryAgain') });
          return;
        }
        toast({ variant: 'error', description: productText('couldNotSendThisCounteroffer') });
      }
    })();
    return succeeded;
  };

  return { offers, isLoading, error, needsSession, form, refresh, act, counter };
}

async function loadOffers(
  currentUserPubky: string | null,
  setOffers: Dispatch<SetStateAction<MarketplaceOffer[]>>,
  setIsLoading: Dispatch<SetStateAction<boolean>>,
  setError: Dispatch<SetStateAction<string | null>>,
  setNeedsSession: Dispatch<SetStateAction<boolean>>,
): Promise<MarketplaceOffer[] | null> {
  if (!currentUserPubky) return null;
  try {
    const loaded = await CommerceController.getMarketplaceOffers();
    setOffers(loaded);
    setError(null);
    setNeedsSession(false);
    return loaded;
  } catch (loadError) {
    // A missing/expired marketplace session is not a dead end: flag it so the
    // surface renders the session-connect affordance with static guidance.
    setNeedsSession(isMarketplaceSessionRequiredError(loadError));
    setError(
      marketplaceFailureMessage(
        marketplaceErrorCode(loadError),
        MARKETPLACE_FAILURE_MESSAGES.offersUnavailable,
        loadError,
      ),
    );
    return null;
  } finally {
    setIsLoading(false);
  }
}
