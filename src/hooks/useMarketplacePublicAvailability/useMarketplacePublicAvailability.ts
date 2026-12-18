'use client';

import { useEffect, useState } from 'react';
import { getCommerceAdapterMode, getCommercePollIntervalMs, isDurableCommerceMode } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { classifyCommercePollError, type CommercePollOutcome, startCommercePoller } from '@/libs/commerce/polling';
import { Logger } from '@/libs/logger/logger';
import type { MarketplacePublicListingAvailability } from '@/services/marketplace/marketplace';

export type PublicListingStockState = MarketplacePublicListingAvailability['state'];

export interface PublicListingStock {
  state: PublicListingStockState;
  /** The seller's store sells it without a stock count (print-on-demand): never sold out. */
  madeToOrder: boolean;
  /** Per-size sold-out flags; empty for a listing that sells one variant. */
  variants: NonNullable<MarketplacePublicListingAvailability['variants']>;
}

export interface MarketplacePublicAvailabilityResult {
  stock: PublicListingStock | null;
  /**
   * True while the public availability read is active for the current listing
   * and activation cycle and the initial response has not yet settled
   * (succeeded, returned null, or failed). Background refreshes keep this false
   * so settled states remain interactive.
   */
  isPending: boolean;
}

/**
 * The listing's stock state, and which sizes are sold out, from the service's public availability read, for
 * a viewer whose marketplace session has lapsed and so cannot read the
 * listing projection. It is read only while `enabled` and exists to show
 * another buyer's hold before the viewer re-approves purchases. `stock` is null
 * while disabled, unread, or when the read fails or finds no listing; `isPending`
 * distinguishes the initial in-flight read from a settled empty or failed read.
 */
export function useMarketplacePublicAvailability(
  sellerPubky: string,
  listingId: string,
  enabled: boolean,
): MarketplacePublicAvailabilityResult {
  const active = enabled && isDurableCommerceMode(getCommerceAdapterMode());
  const [read, setRead] = useState<{ key: string; stock: PublicListingStock | null } | null>(null);
  const key = `${sellerPubky}:${listingId}`;

  useEffect(() => {
    if (!active) {
      setRead((previous) => (previous === null ? previous : null));
      return;
    }
    let current = true;
    const load = async (): Promise<CommercePollOutcome> => {
      try {
        const availability = await CommerceController.getPublicListingAvailability(sellerPubky, listingId);
        if (!current) return 'stop';
        setRead({
          key,
          stock: availability
            ? {
                state: availability.state,
                madeToOrder: availability.madeToOrder === true,
                variants: availability.variants ?? [],
              }
            : null,
        });
        return 'ok';
      } catch (error) {
        Logger.debug('Public listing availability read failed', { error });
        if (!current) return 'stop';
        setRead({ key, stock: null });
        return classifyCommercePollError(error);
      }
    };
    const poller = startCommercePoller({
      poll: load,
      getIntervalMs: getCommercePollIntervalMs,
      refetchOnFocus: true,
    });
    return () => {
      current = false;
      poller.stop();
    };
  }, [active, key, sellerPubky, listingId]);

  const settled = active && read?.key === key;
  return {
    stock: settled ? read.stock : null,
    isPending: active && !settled,
  };
}
