'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CommerceController } from '@/controllers/commerce/commerce';
import {
  classifyMarketplacePickupRefusal,
  type MarketplacePickupRefusal,
  type MarketplacePickupReveal,
} from '@/libs/commerce/pickup';
import { AppError } from '@/libs/error/error';

export type PickupRevealState = 'idle' | 'loading' | 'ready' | 'refused';

export interface UsePickupRevealResult {
  state: PickupRevealState;
  /** The pinned snapshot, held in component memory ONLY (§A1: never persisted to Dexie or any store). */
  reveal: MarketplacePickupReveal | null;
  /** A plain-language refusal message — never a raw error (§7.2). */
  refusalMessage: string | null;
  /** Issues the reveal read. The entitlement is re-evaluated by the service on every call. */
  load: () => Promise<void>;
  /** Drops the in-memory copy (on dialog close). */
  reset: () => void;
}

/** The buyer-facing message per typed refusal (§A3/§A7) — a clear message, not a toast of the raw error. */
function pickupRevealRefusalKey(refusal: MarketplacePickupRefusal | null) {
  switch (refusal) {
    case 'payment_unconfirmed':
      return 'MarketplacePickupRevealDialog.paymentUnconfirmed';
    case 'order_terminal':
      return 'MarketplacePickupRevealDialog.orderClosed';
    case 'sandbox_confirmed':
      return 'MarketplacePickupRevealDialog.sandboxPayment';
    case 'no_pinned_details':
      return 'CheckoutFailures.pickup_no_pinned_details';
    case 'pickup_unavailable':
      return 'MarketplacePickupDetailsEditor.localPickupIsNotAvailableOnThisDeployment';
    case 'not_pickup_order':
      return 'MarketplacePickupRevealDialog.notPickupOrder';
    case 'pickup_not_published':
    case 'terms_change_unresolved':
    case null:
      return 'MarketplacePickupRevealDialog.couldNotShowDetails';
  }
}

/**
 * The buyer's meeting-point reveal (local pickup design §A3): a dedicated,
 * entitled read issued on each view — the response is `no-store` and the
 * pinned snapshot is held in component state only. Nothing is written to
 * Dexie, a Zustand store, or any other persistence: this hook is the whole
 * lifetime of the plaintext on the device (§A1, §7.2 buyer-side caching).
 */
export function usePickupReveal(orderId: string): UsePickupRevealResult {
  const translate = useTranslations();
  const [state, setState] = useState<PickupRevealState>('idle');
  const [reveal, setReveal] = useState<MarketplacePickupReveal | null>(null);
  const [refusal, setRefusal] = useState<MarketplacePickupRefusal | null>(null);

  const load = async () => {
    setState('loading');
    setRefusal(null);
    try {
      const result = await CommerceController.fetchPickupReveal(orderId);
      setReveal(result);
      setState('ready');
    } catch (revealError) {
      const refusal =
        revealError instanceof AppError
          ? ((revealError.context?.refusal as MarketplacePickupRefusal | null | undefined) ??
            classifyMarketplacePickupRefusal(revealError.message))
          : null;
      setReveal(null);
      setRefusal(refusal);
      setState('refused');
    }
  };

  const reset = () => {
    setState('idle');
    setReveal(null);
    setRefusal(null);
  };

  const refusalMessage = state === 'refused' ? translate(pickupRevealRefusalKey(refusal)) : null;
  return { state, reveal, refusalMessage, load, reset };
}
