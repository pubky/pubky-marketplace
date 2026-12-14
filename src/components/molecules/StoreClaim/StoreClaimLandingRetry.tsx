'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { scheduleStoreClaimLandingRetry } from '@/libs/store-claim/store-claim-navigation';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';

export function StoreClaimLandingRetry() {
  const pathname = usePathname();
  const storeState = useStoreState();
  const storeKind = storeState.kind;
  const storeSeller = storeState.kind === 'claimed' ? storeState.seller : null;
  const storeSource = storeState.kind === 'claimed' ? storeState.source : null;
  const storeClaimMode = storeState.kind === 'off' ? false : storeState.claimMode;

  useEffect(() => {
    if (!pathname) return;
    const state =
      storeKind === 'claimed' && storeSeller && storeSource
        ? ({ kind: 'claimed', seller: storeSeller, source: storeSource, claimMode: storeClaimMode } as const)
        : storeKind === 'unclaimed'
          ? ({ kind: 'unclaimed', claimMode: true } as const)
          : storeKind === 'unavailable'
            ? ({ kind: 'unavailable', claimMode: true } as const)
            : ({ kind: 'off' } as const);
    scheduleStoreClaimLandingRetry(pathname, state);
  }, [pathname, storeKind, storeSeller, storeSource, storeClaimMode]);
  return null;
}
