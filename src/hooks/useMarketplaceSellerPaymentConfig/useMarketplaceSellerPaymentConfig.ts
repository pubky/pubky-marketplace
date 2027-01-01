'use client';

import { type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CommerceController } from '@/controllers/commerce/commerce';
import {
  MARKETPLACE_FAILURE_MESSAGES,
  marketplaceErrorCode,
  marketplaceFailureMessage,
  marketplaceRegionRefusalMessage,
} from '@/libs/commerce/failure-messages';
import { bitcoinSetupClaim, type SellerPaymentConfigOwnView } from '@/libs/commerce/payment-methods';
import { isAppError } from '@/libs/error/error';
import { Logger } from '@/libs/logger/logger';
import { toast } from '@/molecules/Toaster/toast';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

const currentSession = () => useCommerceStore.getState().marketplaceSession;

/**
 * Shows the configuration of a later read or save. Its definite Bitcoin answer
 * replaces the claim and supersedes an older full load. An `unavailable`, or a
 * `setup_required` that can't say what the seller has to do, does that too, but
 * only ends a shown connection: a known missing setup and its action stay. From
 * a service that omits the field, the claim and the action stay as shown.
 */
function adoptConfig(
  next: SellerPaymentConfigOwnView | null,
  loadGeneration: RefObject<number>,
  setConfig: Dispatch<SetStateAction<SellerPaymentConfigOwnView | null>>,
  setAccountClaimed: Dispatch<SetStateAction<boolean | null>>,
) {
  const claimed = bitcoinSetupClaim(next);
  if (claimed === null) {
    setConfig((shown) => next && { ...next, bitcoinSetupAction: shown?.bitcoinSetupAction });
    if (!next?.bitcoinSetup) return;
  } else {
    setConfig(next);
  }
  loadGeneration.current += 1;
  setAccountClaimed((shown) => claimed ?? (shown === false ? false : null));
}

/**
 * The seller's "Get paid" configuration: stored rails (loaded from the
 * durable service) and the save action. Watch-only registration is the
 * Bitkit setup grant; `accountClaimed` is the service's uncached
 * `bitcoin_setup` from the same own-config read and save. A new marketplace
 * session, of this seller or another, loads its own configuration, so an
 * answer to a request of the session before counts for nothing.
 */
export function useMarketplaceSellerPaymentConfig() {
  const ui = useTranslations('useMarketplaceSellerPaymentConfig');
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [config, setConfig] = useState<SellerPaymentConfigOwnView | null>(null);
  const [accountClaimed, setAccountClaimed] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Reads overlap: a session refresh can still be in flight when the Bitkit
  // step's read returns. The older read must not put the claim back.
  const loadGeneration = useRef(0);
  const latestLoad = useRef(0);
  const ownConfigGeneration = useRef(0);

  /** Resolves whether Bitkit is connected, or null without an answer for the current session. */
  const load = useCallback(async (): Promise<boolean | null> => {
    const startedSession = currentSession();
    const generation = ++loadGeneration.current;
    latestLoad.current = generation;
    setIsLoading(true);
    setLoadError(null);
    try {
      const loaded = await CommerceController.getMyPaymentConfig();
      if (startedSession !== currentSession()) return null;
      const claimed = bitcoinSetupClaim(loaded);
      if (generation === loadGeneration.current) {
        setConfig(loaded);
        setAccountClaimed(claimed);
      }
      return claimed;
    } catch (error) {
      if (generation === loadGeneration.current) {
        Logger.error('Failed to load the payment configuration', { error });
        setLoadError(
          marketplaceFailureMessage(marketplaceErrorCode(error), MARKETPLACE_FAILURE_MESSAGES.paymentSettings, error),
        );
        setAccountClaimed(null);
      }
      return null;
    } finally {
      // A save or a refresh can supersede this load's answer, but only a newer load keeps loading.
      if (generation === latestLoad.current) setIsLoading(false);
    }
  }, []);

  /**
   * Re-reads only the stored configuration (no loading state), so a USDT
   * reconnect or a "can't be checked" retry can see the service's fresh
   * readiness without blanking the page. Resolves null when the read fails, a
   * newer config-only read superseded it or its session ended. When a full
   * load, a save or a Bitkit confirmation started after it, it resolves its
   * read without applying it, so an older answer never replaces a newer one.
   */
  const refreshOwnConfig = useCallback(async (): Promise<SellerPaymentConfigOwnView | null> => {
    const startedSession = currentSession();
    const generation = ++ownConfigGeneration.current;
    const loadAtStart = loadGeneration.current;
    try {
      const next = await CommerceController.getMyPaymentConfig();
      if (generation !== ownConfigGeneration.current || startedSession !== currentSession()) return null;
      if (loadAtStart !== loadGeneration.current) return next;
      adoptConfig(next, loadGeneration, setConfig, setAccountClaimed);
      return next;
    } catch (error) {
      Logger.error('Failed to refresh the payment configuration', { error });
      return null;
    }
  }, []);

  const commitAccountClaimed = useCallback((claimed: boolean) => {
    loadGeneration.current += 1;
    setAccountClaimed(claimed);
  }, []);

  useEffect(() => {
    let active = true;
    void load().then(() => {
      if (!active) return;
    });
    return () => {
      active = false;
    };
  }, [load, marketplaceSession]);

  const save = useCallback(
    async (input: {
      bitcoinEnabled: boolean;
      paypalMerchantEmail: string;
      /** Sent only when the service reports USDT; omitted keeps the request unchanged. */
      usdtEnabled?: boolean;
    }): Promise<SellerPaymentConfigOwnView | false> => {
      const startedSession = currentSession();
      const paypalMerchantEmail = input.paypalMerchantEmail.trim();
      setIsSaving(true);
      try {
        const saved = await CommerceController.putMyPaymentConfig({
          bitcoinEnabled: input.bitcoinEnabled,
          paypalMerchantEmail: paypalMerchantEmail || null,
          ...(input.usdtEnabled === undefined ? {} : { usdtEnabled: input.usdtEnabled }),
        });
        if (startedSession !== currentSession()) return false;
        loadGeneration.current += 1;
        adoptConfig(saved, loadGeneration, setConfig, setAccountClaimed);
        toast({ title: ui('paymentSettingsSaved') });
        return saved;
      } catch (error) {
        Logger.error('Failed to save the payment configuration', { error });
        // A refusal for the seller's region carries the service code and reason in the error context.
        const regionRefusal = isAppError(error)
          ? marketplaceRegionRefusalMessage(
              { code: error.context?.serviceCode, reason: error.context?.reason },
              'seller',
            )
          : null;
        toast({
          variant: 'error',
          title: ui('savingPaymentSettingsFailed'),
          description:
            regionRefusal ??
            marketplaceFailureMessage(marketplaceErrorCode(error), MARKETPLACE_FAILURE_MESSAGES.paymentSettingsSave),
        });
        return false;
      } finally {
        setIsSaving(false);
      }
    },
    [ui],
  );

  return {
    isLoading,
    isSaving,
    config,
    accountClaimed,
    loadError,
    save,
    refresh: load,
    refreshOwnConfig,
    commitAccountClaimed,
  };
}
