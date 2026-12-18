import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import { STORE_SETUP_PERSIST_KEY } from '../persistedKeys';

type StoreSetupStore = {
  dismissedSellers: string[];
  dismissFinishPanel: (seller: string) => void;
  reset: () => void;
};

export const useStoreSetupStore = create<StoreSetupStore>()(
  devtools(
    persist(
      (set) => ({
        dismissedSellers: [],
        dismissFinishPanel: (seller) =>
          set((state) => ({
            dismissedSellers: state.dismissedSellers.includes(seller)
              ? state.dismissedSellers
              : [...state.dismissedSellers, seller],
          })),
        reset: () => set({ dismissedSellers: [] }),
      }),
      {
        name: STORE_SETUP_PERSIST_KEY,
        partialize: (state) => ({ dismissedSellers: state.dismissedSellers }),
        merge: (persisted, current) => {
          const raw =
            persisted && typeof persisted === 'object' && !Array.isArray(persisted)
              ? (persisted as { dismissedSellers?: unknown }).dismissedSellers
              : undefined;
          const dismissedSellers = Array.isArray(raw)
            ? Array.from(new Set(raw.filter((item): item is string => typeof item === 'string' && item.length > 0)))
            : current.dismissedSellers;
          return { ...current, dismissedSellers };
        },
      },
    ),
    { name: 'store-setup-store', enabled: process.env.NODE_ENV === 'development' },
  ),
);
