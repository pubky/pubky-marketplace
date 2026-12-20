'use client';

import { useRouter } from 'next/navigation';
import { useLiveQuery } from 'dexie-react-hooks';
import { useTranslations } from 'next-intl';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useRequireAuth } from '@/hooks/useRequireAuth/useRequireAuth';
import { cartItemVariantNeedsReselection, variantIdentityKey } from '@/libs/commerce/listing-variants';
import { commerceListingShippingMinor, commerceVariantUnitPrice } from '@/libs/commerce/marketplace-records';
import type { MarketplaceFulfillmentMethod } from '@/libs/commerce/pickup';
import { sumMoneyByAsset } from '@/libs/commerce/pricing';
import { listingZonePricing } from '@/libs/commerce/shipping-groups';
import type { CommerceListingModelSchema } from '@/models/commerce/commerce.schema';
import { toast } from '@/molecules/Toaster/toast';
import { useAuthStore } from '@/stores/auth/auth.store';

export interface MarketplaceCartItem {
  id: string;
  listingId: string;
  variantId: string;
  quantity: number;
  variantIdentity?: string;
  variantLabel?: string[];
  variantNeedsReselection?: boolean;
  awardId?: string | null;
  awardOfferRevision?: number | null;
  pricingSource?: 'listing' | 'offer';
  listing: CommerceListingModelSchema;
}

export interface MarketplaceCartGroup {
  sellerPubky: string;
  items: MarketplaceCartItem[];
  subtotals: ReturnType<typeof sumMoneyByAsset>;
}

/**
 * Shipping for the lines that ship at their listing's flat rate: a pickup or digital line adds none, even beside
 * shipped ones. A zone-priced line is left out: its price depends on the destination and is quoted per group by
 * `useMarketplaceShippingGroups`.
 */
export function marketplaceCartShippingTotals(
  groups: MarketplaceCartGroup[],
  fulfillmentForItem: (item: MarketplaceCartItem) => MarketplaceFulfillmentMethod | undefined,
): { totals: ReturnType<typeof sumMoneyByAsset>; hasCalculatedShipping: boolean } {
  const shippingLines: Array<{ money: { amountMinor: number; currency: string; exponent: number }; quantity: number }> =
    [];
  let hasCalculatedShipping = false;
  for (const group of groups) {
    for (const item of group.items) {
      if (cartItemVariantNeedsReselection(item)) continue;
      if (fulfillmentForItem(item) !== 'shipping') continue;
      if (listingZonePricing(item.listing.record) !== null) continue;
      const options = item.listing.record.shippingOptions ?? [];
      if (options.length === 0) continue;
      const shippingMinor = commerceListingShippingMinor(options);
      const option = options.find(
        (candidate) =>
          (candidate.pricing === 'flat' && candidate.price.amountMinor === shippingMinor) ||
          (candidate.pricing === 'free' && shippingMinor === 0),
      );
      if (!option) {
        hasCalculatedShipping = true;
        continue;
      }
      const price = priceForCartItem(item);
      if (price) {
        shippingLines.push({ money: { ...price, amountMinor: shippingMinor }, quantity: 1 });
      }
    }
  }
  return { totals: sumMoneyByAsset(shippingLines), hasCalculatedShipping };
}

function cartItemExpectedVariantIdentity(item: MarketplaceCartItem): string | undefined {
  if (item.variantIdentity !== undefined) return item.variantIdentity;
  const variant = item.listing.record.variants.find(({ id }) => id === item.variantId);
  if (!variant) return undefined;
  return variantIdentityKey({ id: variant.id, sku: variant.sku, options: variant.options ?? {} });
}

export function priceForCartItem(item: MarketplaceCartItem) {
  if (cartItemVariantNeedsReselection(item)) return null;
  const variant = item.listing.record.variants.find(({ id }) => id === item.variantId);
  return commerceVariantUnitPrice(item.listing.record, variant);
}

export function groupMarketplaceCartItems(items: MarketplaceCartItem[]): MarketplaceCartGroup[] {
  const groups = new Map<string, MarketplaceCartItem[]>();
  for (const item of items) {
    const sellerPubky = item.listing.record.ownerPubky;
    groups.set(sellerPubky, [...(groups.get(sellerPubky) ?? []), item]);
  }
  return [...groups.entries()].map(([sellerPubky, groupItems]) => ({
    sellerPubky,
    items: groupItems,
    subtotals: sumMoneyByAsset(
      groupItems.flatMap((item) => {
        const price = priceForCartItem(item);
        return price ? [{ money: price, quantity: item.quantity }] : [];
      }),
    ),
  }));
}

export function useMarketplaceCart() {
  const ui = useTranslations('useMarketplaceCart');
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const { requireAuth } = useRequireAuth();
  const router = useRouter();
  const items = useLiveQuery(async () => {
    if (!currentUserPubky) return [];
    const rows = await CommerceController.getCartItems();
    const enriched = await Promise.all(
      rows.map(async (row) => {
        const separator = row.listing_id.indexOf(':');
        const listing = await CommerceController.getListing(
          row.listing_id.slice(0, separator),
          row.listing_id.slice(separator + 1),
        );
        return listing
          ? {
              id: row.id,
              listingId: row.listing_id,
              variantId: row.variant_id,
              quantity: row.quantity,
              ...(row.variant_identity !== undefined ? { variantIdentity: row.variant_identity } : {}),
              ...(row.variant_label !== undefined ? { variantLabel: row.variant_label } : {}),
              variantNeedsReselection: cartItemVariantNeedsReselection({
                variantId: row.variant_id,
                variantIdentity: row.variant_identity,
                pricingSource: row.pricing_source ?? 'listing',
                listing: { record: listing.record },
              }),
              awardId: row.award_id ?? null,
              awardOfferRevision: row.award_offer_revision ?? null,
              pricingSource: row.pricing_source ?? 'listing',
              listing: {
                id: listing.id,
                seller_id: listing.seller_id,
                listing_id: listing.listing_id,
                record: listing.record,
                revision: listing.revision,
                state: listing.state,
                category_id: listing.category_id,
                format: listing.format,
                currency: listing.currency,
                price_minor: listing.price_minor,
                sync_status: listing.sync_status,
                updated_at: listing.updated_at,
              },
            }
          : null;
      }),
    );
    return enriched.filter((item) => item !== null);
  }, [currentUserPubky]);

  const add = async (listingId: string, variantId: string, quantity = 1, expectedVariantIdentity?: string) => {
    const mutation = requireAuth(async () => {
      const activeUserPubky = useAuthStore.getState().currentUserPubky ?? currentUserPubky;
      if (activeUserPubky && listingId.startsWith(`${activeUserPubky}:`)) {
        toast({ variant: 'error', description: ui('youCannotBuyYourOwnListing') });
        return;
      }
      try {
        if (expectedVariantIdentity !== undefined) {
          await CommerceController.commitUpsertCartItem(listingId, variantId, quantity, expectedVariantIdentity);
        } else {
          await CommerceController.commitUpsertCartItem(listingId, variantId, quantity);
        }
        toast({
          title: ui('addedToCart'),
          action: {
            label: ui('viewCart'),
            altText: ui('viewCart'),
            onClick: () => router.push(MARKETPLACE_ROUTES.CART),
          },
        });
      } catch {
        toast({ variant: 'error', description: ui('couldNotAddThisItemToTheCart') });
      }
    });
    await mutation;
  };

  const update = async (listingId: string, variantId: string, quantity: number) => {
    const existing = items?.find(
      (item) => item.listingId === listingId && item.variantId === variantId && item.pricingSource !== 'offer',
    );
    if (existing && cartItemVariantNeedsReselection(existing)) return;
    const expectedIdentity = existing ? cartItemExpectedVariantIdentity(existing) : undefined;
    try {
      if (expectedIdentity !== undefined) {
        await CommerceController.commitUpsertCartItem(listingId, variantId, quantity, expectedIdentity);
      } else {
        await CommerceController.commitUpsertCartItem(listingId, variantId, quantity);
      }
    } catch {
      toast({ variant: 'error', description: ui('couldNotAddThisItemToTheCart') });
    }
  };

  const addAward = async (
    listingId: string,
    variantId: string,
    quantity: number,
    awardId: string,
    offerRevision: number,
  ): Promise<boolean> => {
    try {
      await CommerceController.commitUpsertAwardCartItem(listingId, variantId, quantity, awardId, offerRevision);
      return true;
    } catch {
      toast({ variant: 'error', description: ui('couldNotStartCheckoutForThisOffer') });
      return false;
    }
  };

  const remove = async (listingId: string, variantId: string, awardId?: string, showUndo = true) => {
    const removedItem = items?.find(
      (item) => item.listingId === listingId && item.variantId === variantId && (item.awardId ?? undefined) === awardId,
    );
    try {
      await CommerceController.commitDeleteCartItem(listingId, variantId, awardId);
    } catch {
      toast({ variant: 'error', description: ui('couldNotRemoveThisItem') });
      return;
    }
    if (
      !showUndo ||
      !removedItem ||
      cartItemVariantNeedsReselection(removedItem) ||
      useAuthStore.getState().currentUserPubky !== currentUserPubky
    )
      return;

    const undoExpectedIdentity = cartItemExpectedVariantIdentity(removedItem);
    // Once removed, a legacy row cannot be stamped when a refresh reuses its variant id.
    if (!removedItem.awardId && undoExpectedIdentity === undefined) return;
    let undone = false;
    const undo = async () => {
      if (undone || useAuthStore.getState().currentUserPubky !== currentUserPubky) return;
      undone = true;
      try {
        // Leave an item that was already re-added unchanged.
        const currentItems = await CommerceController.getCartItems();
        if (useAuthStore.getState().currentUserPubky !== currentUserPubky) return;
        if (currentItems.some((item) => item.id === removedItem.id)) return;
        if (removedItem.awardId) {
          await CommerceController.commitUpsertAwardCartItem(
            listingId,
            variantId,
            removedItem.quantity,
            removedItem.awardId,
            removedItem.awardOfferRevision,
          );
        } else if (undoExpectedIdentity !== undefined) {
          await CommerceController.commitUpsertCartItem(
            listingId,
            variantId,
            removedItem.quantity,
            undoExpectedIdentity,
          );
        }
      } catch {
        toast({ variant: 'error', description: ui('couldNotRestoreThisItemPleaseAddIt') });
      }
    };

    toast({
      title: ui('itemRemoved'),
      durationMs: 5_000,
      action: {
        label: ui('undo'),
        altText: ui('restoreTitleToCart', { title: String(removedItem.listing.record.title) }),
        onClick: () => void undo(),
      },
    });
  };

  const clear = async () => {
    await CommerceController.commitClearCart();
  };

  // One subtotal per pricing asset: minor units of different assets (USD
  // cents, bitcoin base units) are never added into one false number.
  const cartItems = items ?? [];
  const ordinaryItems = cartItems.filter((item) => item.pricingSource === 'listing');
  const awardItems = cartItems.filter((item) => item.pricingSource === 'offer');
  const subtotals = sumMoneyByAsset(
    ordinaryItems.flatMap((item) => {
      const price = priceForCartItem(item);
      return price ? [{ money: price, quantity: item.quantity }] : [];
    }),
  );

  const hasVariantReselection = ordinaryItems.some(cartItemVariantNeedsReselection);

  return {
    items: cartItems,
    ordinaryItems,
    awardItems,
    itemCount: cartItems.reduce((total, item) => total + item.quantity, 0),
    subtotals,
    groups: groupMarketplaceCartItems(ordinaryItems),
    hasVariantReselection,
    isLoading: items === undefined,
    add,
    addAward,
    update,
    remove,
    clear,
  };
}
