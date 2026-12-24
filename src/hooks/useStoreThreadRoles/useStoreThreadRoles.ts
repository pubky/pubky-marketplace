'use client';

import type { StoreThreadRoles } from '@/pipes/commerce/store-seller-side';
import { useChatStore } from '@/stores/chat/chat.store';

/**
 * In store mode, a buyer's only allowed chat peer is the claimed store seller, so
 * thread scoping needs no order-history roles fetch or retry loop. Returns the store
 * slot directly (always `null` in production).
 */
export function useStoreThreadRoles(): StoreThreadRoles | null {
  return useChatStore((state) => state.storeThreadRoles);
}
