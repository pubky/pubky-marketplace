'use client';

import { useTranslations } from 'next-intl';
import { getCommerceAdapterMode, isDurableCommerceMode } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { ConnectorsController } from '@/controllers/connectors/connectors';
import { isConnectorsUnavailableError } from '@/libs/commerce/connectors';
import { toast } from '@/molecules/Toaster/toast';
import { linkableListingsFrom } from '@/pipes/commerce/connector-listing-links';
import { useAuthStore } from '@/stores/auth/auth.store';

/**
 * After the seller publishes listings outside a store import (a CSV import, a
 * listing made by hand), links each one that matches a product of a connected
 * store without guessing, so its stock follows the store and its orders reach
 * it. Says what it linked; a store that could not be checked is named, so an
 * unlinked listing is never missed quietly. A server without store connections
 * has nothing to link.
 */
export function useStoreListingAutoLink() {
  const ui = useTranslations('useStoreListingAutoLink');
  const sellerPubky = useAuthStore((state) => state.currentUserPubky);
  const enabled = isDurableCommerceMode(getCommerceAdapterMode()) && Boolean(sellerPubky);

  const run = async (): Promise<void> => {
    if (!enabled || !sellerPubky) return;
    try {
      const listings = linkableListingsFrom(await CommerceController.getListingsBySeller(sellerPubky));
      const { linked, resent, failedStores } = await ConnectorsController.commitAutoLinkAcrossStores(listings);
      if (linked > 0) {
        toast({
          title: ui('linkedValue2LinkedToYourStore', {
            linked: String(linked),
            value2: String(linked === 1 ? 'listing' : 'listings'),
          }),
          description: ui('matchedBySkuOrProductHandleSoStock', {
            value1: String(resent > 0 ? ` ${resent} ${resent === 1 ? 'order' : 'orders'} sent again.` : ''),
          }),
        });
      }
      if (failedStores.length > 0) {
        toast({
          variant: 'warning',
          title: ui('couldNotCheckYourStoreForMatchingProducts'),
          description: ui('openStoreConnectionsToLinkYourNewListings2', {
            value1: String(failedStores.map((store) => store.domain).join(', ')),
          }),
        });
      }
    } catch (error) {
      if (isConnectorsUnavailableError(error)) return;
      toast({
        variant: 'warning',
        title: ui('couldNotCheckYourStoreForMatchingProducts'),
        description: ui('openStoreConnectionsToLinkYourNewListings'),
      });
    }
  };

  return { run };
}
