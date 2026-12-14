'use client';

import { createContext, type ReactNode, useContext } from 'react';
import { getStoreState, type StoreState } from '@/config/store-mode';

const StoreStateContext = createContext<StoreState | undefined>(undefined);

/**
 * Publishes the request-resolved `StoreState` from the Server Component root layout into the
 * Client Component tree so SSR of client components matches browser hydration in claim mode.
 */
export function StoreStateProvider({ state, children }: { state: StoreState; children: ReactNode }) {
  return <StoreStateContext.Provider value={state}>{children}</StoreStateContext.Provider>;
}

/** Request-scoped store state inside React components, falling back to `getStoreState()` outside the provider. */
export function useStoreState(): StoreState {
  return useContext(StoreStateContext) ?? getStoreState();
}

/** Claimed store seller pubky inside React components, or `null` outside a claimed store. */
export function useStoreSeller(): string | null {
  const state = useStoreState();
  return state.kind === 'claimed' ? state.seller : null;
}
