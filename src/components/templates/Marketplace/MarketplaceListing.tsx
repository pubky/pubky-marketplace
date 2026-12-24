'use client';

import { type MutableRefObject, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  Bell,
  ChevronDown,
  Flag,
  Hash,
  Heart,
  Loader2,
  MapPin,
  Package,
  PlaneTakeoff,
  Share2,
  ShieldCheck,
  ShoppingCart,
  Store,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import {
  getMarketplaceHomeRoute,
  getMarketplaceListingRoute,
  getMarketplaceShopRoute,
  MARKETPLACE_ROUTES,
} from '@/app/routes';
import { TagKind } from '@/application/tag/tag.types';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import { withPublicPath } from '@/config/base-path';
import {
  getCommerceAdapterMode,
  isDurableCommerceMode,
  isTransactionalCommerceMode,
  sellsLocksItems,
} from '@/config/commerce';
import { getDefaultUrl } from '@/config/metadata';
import { getSocialHostUrl } from '@/config/social';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useCommerceFavorite } from '@/hooks/useCommerceFavorite/useCommerceFavorite';
import { useDefaultAddressCountry } from '@/hooks/useDefaultAddressCountry/useDefaultAddressCountry';
import {
  type ListingShippingPreviewState,
  useListingShippingPreview,
} from '@/hooks/useListingShippingPreview/useListingShippingPreview';
import { useLiveSellerShop } from '@/hooks/useLiveSellerShop/useLiveSellerShop';
import { useMarketplaceCart } from '@/hooks/useMarketplaceCart/useMarketplaceCart';
import { useMarketplaceMediaUrl } from '@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl';
import { useMarketplaceOffers } from '@/hooks/useMarketplaceOffers/useMarketplaceOffers';
import { useMarketplaceOrders } from '@/hooks/useMarketplaceOrders/useMarketplaceOrders';
import { useMarketplaceProjection } from '@/hooks/useMarketplaceProjection/useMarketplaceProjection';
import { useMarketplacePublicAvailability } from '@/hooks/useMarketplacePublicAvailability/useMarketplacePublicAvailability';
import { useListingRating, useMarketplaceReviews } from '@/hooks/useMarketplaceReviews/useMarketplaceReviews';
import { useMeasurementSystem } from '@/hooks/useMeasurementSystem/useMeasurementSystem';
import { useRegionAvailability } from '@/hooks/useRegionAvailability/useRegionAvailability';
import { useRequireAuth } from '@/hooks/useRequireAuth/useRequireAuth';
import { useSellerPaymentBadges } from '@/hooks/useSellerPaymentBadges/useSellerPaymentBadges';
import { getAuctionPhase } from '@/libs/commerce/auction-phase';
import {
  CHECKOUT_HOLD_COPY,
  findViewerAcceptedOfferHold,
  findViewerPendingHoldOrder,
} from '@/libs/commerce/checkout-hold';
import { getMarketplaceCheckoutRoute, getMarketplaceOfferCheckoutRoute } from '@/libs/commerce/checkout-phase';
import { digitalDeliveryBadgeLabel } from '@/libs/commerce/digital';
import { sellerDeclaration } from '@/libs/commerce/eu-region';
import { MARKETPLACE_FAILURE_MESSAGES } from '@/libs/commerce/failure-messages';
import { formatCommerceCondition, formatCommerceMoney } from '@/libs/commerce/format';
import {
  everyOfferedVariantSoldOut,
  firstAvailableVariantId,
  isVariantMissingFromAvailability,
  isVariantSoldOut,
  listingSoldOutVariantIds,
  madeToOrderVariantIds,
  missingAvailabilityVariantIds,
  projectionReadsSoldOut,
  variantIdentityKey,
} from '@/libs/commerce/listing-variants';
import {
  commerceListingFulfillmentMethods,
  type CommerceListingRecord,
  commerceListingTakesOffers,
  commerceVariantUnitPrice,
} from '@/libs/commerce/marketplace-records';
import type { MarketplaceFulfillmentMethod } from '@/libs/commerce/pickup';
import { formatShippingEstimate, type ShippingText } from '@/libs/commerce/shipping-quote-copy';
import {
  countryDisplayName,
  formatShipsToCountries,
  shopShipsToCountries,
  shopShipsToRestriction,
} from '@/libs/commerce/ships-to';
import { buildMarketplaceListingAggregateId } from '@/libs/commerce/transaction-commands';
import { formatPackageDimensions, formatWeight } from '@/libs/commerce/units';
import { Logger } from '@/libs/logger/logger';
import { RegionAvailabilityNotice } from '@/molecules/Marketplace/RegionAvailabilityNotice';
import { SellerSaleTerms } from '@/molecules/Marketplace/SellerSaleTerms';
import { SellerStatusBadge } from '@/molecules/Marketplace/SellerStatusBadge';
import { MarketplaceFulfillmentBadge } from '@/molecules/MarketplaceFulfillmentBadge/MarketplaceFulfillmentBadge';
import { MarketplacePaymentMethodBadges } from '@/molecules/MarketplacePaymentMethodBadges/MarketplacePaymentMethodBadges';
import { MarketplaceReviewFilterRating } from '@/molecules/MarketplaceReviewFilterRating/MarketplaceReviewFilterRating';
import { MarketplaceSellerIdentity } from '@/molecules/MarketplaceSellerIdentity/MarketplaceSellerIdentity';
import { MarketplaceSnippetRating } from '@/molecules/MarketplaceSnippetRating/MarketplaceSnippetRating';
import { toast } from '@/molecules/Toaster/toast';
import { ChatEntryButton } from '@/organisms/Chat/ChatEntryButton';
import { DialogReportPost } from '@/organisms/DialogReportPost/DialogReportPost';
import { MarketplaceAuctionPanel } from '@/organisms/Marketplace/MarketplaceAuctionPanel';
import { MarketplaceBidDialog } from '@/organisms/Marketplace/MarketplaceBidDialog';
import { MarketplaceCommunityTags } from '@/organisms/Marketplace/MarketplaceCommunityTags';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceDigitalDeliveryNotice } from '@/organisms/Marketplace/MarketplaceDigitalDeliveryNotice';
import { MarketplaceIndicativePrice } from '@/organisms/Marketplace/MarketplaceIndicativePrice';
import { MarketplaceListingOwnerPanel } from '@/organisms/Marketplace/MarketplaceListingOwnerPanel';
import { MarketplaceListingSpecifics } from '@/organisms/Marketplace/MarketplaceListingSpecifics';
import { MarketplaceMediaGallery } from '@/organisms/Marketplace/MarketplaceMediaGallery';
import { MarketplaceOfferDialog } from '@/organisms/Marketplace/MarketplaceOfferDialog';
import { MarketplaceReviewsSection } from '@/organisms/Marketplace/MarketplaceReviewsSection';
import { MarketplaceSectionNav } from '@/organisms/Marketplace/MarketplaceSectionNav';
import { MarketplaceSessionConnectDialog } from '@/organisms/Marketplace/MarketplaceSessionConnectDialog';
import { MarketplaceSimilarItems } from '@/organisms/Marketplace/MarketplaceSimilarItems';
import { MarketplaceVariantPicker } from '@/organisms/Marketplace/MarketplaceVariantPicker';
import { StoreReportListingDialog } from '@/organisms/Marketplace/StoreReportListingDialog';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';
import { MarketplaceSessionService } from '@/services/marketplace/marketplace-session';
import { isAuthSessionPending } from '@/stores/auth/auth.selectors';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { MarketplaceListingDetailSkeleton } from './Marketplace.skeleton';

export interface MarketplaceListingProps {
  shareOrigin?: string;
  sellerPubky: string;
  listingId: string;
}

type MarketplaceSessionValue = ReturnType<typeof useCommerceStore.getState>['marketplaceSession'];

interface PendingPurchaseIntent {
  buyerPubky: string;
  sellerPubky: string;
  listingId: string;
  variantId: string;
  variantIdentity: string;
  source: 'existing-session' | 'session-dialog';
  refreshStarted: boolean;
  queuedSession: MarketplaceSessionValue;
}

type ReservedHoldOwnership = 'none' | 'viewer' | 'loading' | 'unresolved' | 'other_buyer';

function classifyReservedHoldOwnership(params: {
  projectionIsReserved: boolean;
  viewerHoldOrder: { orderId: string } | null;
  viewerOfferHold: { offerId: string } | null;
  ordersLoading: boolean;
  offersLoading: boolean;
  ordersUnresolved: boolean;
  offersUnresolved: boolean;
}): ReservedHoldOwnership {
  if (!params.projectionIsReserved) return 'none';
  if (params.viewerHoldOrder || params.viewerOfferHold) return 'viewer';
  if (params.ordersLoading || params.offersLoading) return 'loading';
  if (params.ordersUnresolved || params.offersUnresolved) return 'unresolved';
  return 'other_buyer';
}

type ListingRevisionRefreshState =
  | { status: 'idle'; key: null }
  | { status: 'pending'; key: string }
  | { status: 'failed'; key: string };

const IDLE_LISTING_REFRESH_STATE: ListingRevisionRefreshState = { status: 'idle', key: null };
const EMPTY_VARIANT_IDS: ReadonlySet<string> = new Set();

type CachedListingValue = Awaited<ReturnType<typeof CommerceController.getListing>>;

interface CanonicalListingRefreshContext {
  sellerPubky: string;
  listingId: string;
  targetRevision: number | null;
  expectedVariantIds: ReadonlySet<string> | null;
  requireBuyableStock: boolean;
  madeToOrderIds: ReadonlySet<string>;
  expectedGeneration: { writeId: string | undefined };
  key: string;
  attemptKey: string;
  generationRef: MutableRefObject<number>;
  inFlightKeyRef: MutableRefObject<string | null>;
  autoAttemptedKeyRef: MutableRefObject<string | null>;
  setRefreshState: (state: ListingRevisionRefreshState) => void;
}

function isCachedListingCaughtUp(
  cached: CachedListingValue,
  targetRevision: number | null,
  expectedVariantIds: ReadonlySet<string> | null,
  requireBuyableStock: boolean,
  madeToOrderIds: ReadonlySet<string>,
): boolean {
  if (!cached) return false;
  if (cached.sync_status !== 'synced') return true;
  if (targetRevision !== null) {
    return cached.record.revision >= targetRevision;
  }
  if (expectedVariantIds && expectedVariantIds.size > 0) {
    return cached.record.variants.some(
      (variant) =>
        variant.enabled &&
        expectedVariantIds.has(variant.id) &&
        (variant.quantity > 0 || madeToOrderIds.has(variant.id)),
    );
  }
  if (requireBuyableStock) {
    return cached.record.variants.some(
      (variant) => variant.enabled && (variant.quantity > 0 || madeToOrderIds.has(variant.id)),
    );
  }
  return true;
}

function startCanonicalListingRefresh(ctx: CanonicalListingRefreshContext): void {
  if (ctx.inFlightKeyRef.current === ctx.key) return;
  ctx.autoAttemptedKeyRef.current = ctx.attemptKey;
  if (typeof CommerceController.refreshListing !== 'function') {
    ctx.setRefreshState({ status: 'failed', key: ctx.key });
    return;
  }
  const generation = ++ctx.generationRef.current;
  ctx.inFlightKeyRef.current = ctx.key;
  ctx.setRefreshState({ status: 'pending', key: ctx.key });
  void Promise.resolve()
    .then(() =>
      CommerceController.refreshListing(ctx.sellerPubky, ctx.listingId, {
        preservePending: true,
        expectedGeneration: ctx.expectedGeneration,
      }),
    )
    .then(async () => {
      if (ctx.generationRef.current !== generation) return;
      let cached: CachedListingValue = null;
      if (typeof CommerceController.getListing === 'function') {
        try {
          cached = await CommerceController.getListing(ctx.sellerPubky, ctx.listingId);
        } catch {
          cached = null;
        }
      }
      if (ctx.generationRef.current !== generation) return;
      if (ctx.inFlightKeyRef.current === ctx.key) {
        ctx.inFlightKeyRef.current = null;
      }
      if (
        isCachedListingCaughtUp(
          cached,
          ctx.targetRevision,
          ctx.expectedVariantIds,
          ctx.requireBuyableStock,
          ctx.madeToOrderIds,
        )
      ) {
        ctx.setRefreshState(IDLE_LISTING_REFRESH_STATE);
        return;
      }
      ctx.setRefreshState({ status: 'failed', key: ctx.key });
    })
    .catch((refreshError: unknown) => {
      Logger.debug('Listing refresh after stale canonical record failed', {
        sellerPubky: ctx.sellerPubky,
        listingId: ctx.listingId,
        listingRevision: ctx.targetRevision,
        error: refreshError,
      });
      if (ctx.generationRef.current !== generation) return;
      if (ctx.inFlightKeyRef.current === ctx.key) {
        ctx.inFlightKeyRef.current = null;
      }
      ctx.setRefreshState({ status: 'failed', key: ctx.key });
    });
}

export function MarketplaceListing({ sellerPubky, listingId, shareOrigin }: MarketplaceListingProps) {
  const listingText = useTranslations('MarketplaceListingForm');
  const productText = useTranslations('ProductCopy');
  const displayLocale = useLocale();
  const shippingText = useTranslations('ShippingQuote');
  const ui = useTranslations('MarketplaceListing');
  const cartText = useTranslations('useMarketplaceCart');
  const checkout = useTranslations('CheckoutFailures');
  const [fetchErrorKey, setFetchErrorKey] = useState<'removed' | 'loadFailed' | null>(null);
  // Local cache answers `null` instantly for a listing this device has never
  // seen, while the network fetch is still in flight — without tracking the
  // fetch, the page flashes "Listing unavailable" before the record lands.
  const [isFetchSettled, setIsFetchSettled] = useState(false);
  const [selectedVariantId, setSelectedVariantId] = useState('');
  const [explicitChoice, setExplicitChoice] = useState<{
    scope: string;
    variantId: string;
    variantIdentity: string;
  } | null>(null);
  const [removedChoiceScope, setRemovedChoiceScope] = useState<string | null>(null);
  const [listingRefreshState, setListingRefreshState] =
    useState<ListingRevisionRefreshState>(IDLE_LISTING_REFRESH_STATE);
  const [showSessionRequired, setShowSessionRequired] = useState(false);
  // The Buy intent that opened the approval card. Kept as structured IDs so both
  // dialog approval and background session restore re-validate against the
  // refreshed listing, availability, region, and variant state before adding.
  const pendingPurchaseRef = useRef<PendingPurchaseIntent | null>(null);
  const dialogConnectedCloseRef = useRef(false);
  const refreshGenerationRef = useRef(0);
  const inFlightRefreshKeyRef = useRef<string | null>(null);
  const autoAttemptedRefreshKeyRef = useRef<string | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const adapterMode = getCommerceAdapterMode();
  const storeState = useStoreState();
  const storeMode = storeState.kind !== 'off';
  // The sandbox serves only its seeded catalog; a store reads its real seller's homeserver in every mode.
  const readsLocalCatalogOnly = adapterMode === 'sandbox' && !storeMode;
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const isAuthPending = useAuthStore(isAuthSessionPending);
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const isMarketplaceSessionRestoring = useCommerceStore((state) => state.isRestoringMarketplaceSession);
  const { requireAuth } = useRequireAuth();
  const isOwner = currentUserPubky === sellerPubky;
  const favorite = useCommerceFavorite(`${sellerPubky}:${listingId}`);
  const negotiation = useMarketplaceProjection(sellerPubky, listingId);
  const publicAvailability = useMarketplacePublicAvailability(sellerPubky, listingId, negotiation.needsSession);
  const publicStock = publicAvailability.stock;
  const availability = negotiation.projection ?? publicStock;
  const listingRating = useListingRating(sellerPubky, listingId);
  // One list for the review section and the rating line under the title, so a reviewer chip changes both.
  const reviews = useMarketplaceReviews({ sellerPubky, listingId });
  const paymentBadges = useSellerPaymentBadges(sellerPubky);
  const cart = useMarketplaceCart();
  const orders = useMarketplaceOrders();
  const offers = useMarketplaceOffers();
  const sessionPubky = MarketplaceSessionService.getActiveSession()?.pubky ?? null;
  const measurementSystem = useMeasurementSystem();
  const aggregateId = buildMarketplaceListingAggregateId(sellerPubky, listingId);

  useEffect(() => {
    if (readsLocalCatalogOnly) {
      setIsFetchSettled(true);
      return;
    }
    let active = true;
    setFetchErrorKey(null);
    setIsFetchSettled(false);
    CommerceController.getOrFetchListing(sellerPubky, listingId)
      .catch(async (fetchError: unknown) => {
        let confirmedRemoved = false;
        try {
          confirmedRemoved = await CommerceController.isListingConfirmedRemoved(sellerPubky, listingId, fetchError);
        } catch {
          confirmedRemoved = false;
        }
        if (active) {
          setFetchErrorKey(confirmedRemoved ? 'removed' : 'loadFailed');
        }
      })
      .finally(() => {
        if (active) setIsFetchSettled(true);
      });
    return () => {
      active = false;
    };
  }, [readsLocalCatalogOnly, listingId, sellerPubky]);

  // Best-effort: a direct visit may not have the seller's shop cached, and it carries the shop
  // name, vacation notice and destination countries. A seller's later change (seller type,
  // country) repaints the shop below and lifts or sets the EU fence.
  useLiveSellerShop(sellerPubky, { enabled: !readsLocalCatalogOnly });

  const listing = useLiveQuery(() => CommerceController.getListing(sellerPubky, listingId), [sellerPubky, listingId]);
  const listingIsSynced = listing?.sync_status === 'synced';
  const listingWriteId = listing?.write_id;
  // Staged (pending/local/failed) local stock overrides apply only when the
  // listing's owner is viewing their own edit; a different buyer on the same
  // browser still sees authoritative service stock and cannot buy unconfirmed data.
  const ownerViewingStagedListing = isOwner && listing !== undefined && listing !== null && !listingIsSynced;
  const applyServerAvailability = !ownerViewingStagedListing;
  const soldOutVariants = applyServerAvailability ? listingSoldOutVariantIds(availability) : EMPTY_VARIANT_IDS;
  const madeToOrderVariants = madeToOrderVariantIds(
    negotiation.projection ?? publicStock,
    listing?.record.variants ?? [],
  );
  const shop = useLiveQuery(() => CommerceController.getShop(sellerPubky), [sellerPubky]);
  const auctionEndsAt =
    listing?.record.sale.format === 'auction'
      ? (negotiation.projection?.auction?.endsAt ?? listing.record.sale.endsAt)
      : null;
  const auctionStatus = negotiation.projection?.auction?.status;
  const auctionPhase =
    listing?.record.sale.format === 'auction'
      ? getAuctionPhase(listing.record.sale.startsAt, auctionEndsAt ?? listing.record.sale.endsAt, nowMs, auctionStatus)
      : null;
  const shopAvatarUrl = useMarketplaceMediaUrl(shop?.record.avatarUrl);
  const publishedMethods = listing ? commerceListingFulfillmentMethods(listing.record.fulfillmentMethods) : [];
  const region = useRegionAvailability({
    sellerPubky,
    shop: shop?.record,
    digital: publishedMethods.includes('digital') && !publishedMethods.some((m) => m === 'shipping' || m === 'pickup'),
    isOwner,
  });
  const regionRefused = region.refusal !== null || region.needsCountry;
  const regionBlocked = regionRefused || region.commerce.held;
  const defaultAddressCountry = useDefaultAddressCountry();
  const listedSale = listing?.record.sale;
  const listedPrice = listedSale?.format === 'fixed_price' ? listedSale.unitPrice : listedSale?.startingPrice;
  const previewSelectedVariant = listing
    ? (listing.record.variants.find(({ id }) => id === selectedVariantId) ?? listing.record.variants[0])
    : undefined;
  const effectivePreviewPrice =
    negotiation.projection?.auction?.currentPrice ??
    (listing ? commerceVariantUnitPrice(listing.record, previewSelectedVariant) : undefined) ??
    listedPrice ??
    null;
  const shopRestriction = shopShipsToRestriction(shop?.record);
  const zoneShipping = useListingShippingPreview(
    listing?.record,
    region.buyerCountry ?? (defaultAddressCountry === '' ? null : defaultAddressCountry),
    effectivePreviewPrice,
    shopRestriction === undefined ? 'unusable' : shopRestriction,
  );
  const declaration = shop ? sellerDeclaration(shop.record) : 'unknown';

  const listingScope = `${sellerPubky}:${listingId}`;
  const activeExplicitChoice = explicitChoice?.scope === listingScope ? explicitChoice : null;
  const removedChoicePrompt = removedChoiceScope === listingScope;
  const missingAvailabilityVariants = applyServerAvailability
    ? missingAvailabilityVariantIds(listing?.record.variants ?? [], availability)
    : EMPTY_VARIANT_IDS;
  const projectionTargetRevision =
    adapterMode !== 'sandbox' && isDurableCommerceMode(adapterMode) && negotiation.projection
      ? negotiation.projection.listingRevision
      : null;
  const recordRevisionStale =
    listingIsSynced && projectionTargetRevision !== null && projectionTargetRevision > listing.record.revision;
  const availabilityRows = availability?.variants ?? [];
  const buyableAvailabilityIds = new Set(
    availability?.state === 'available'
      ? availabilityRows.filter((row) => !row.soldOut).map((row) => row.variantId)
      : [],
  );
  const buyableAvailabilityKey = buyableAvailabilityIds.size > 0 ? [...buyableAvailabilityIds].sort().join(',') : '';
  const madeToOrderKey = madeToOrderVariants.size > 0 ? [...madeToOrderVariants].sort().join(',') : '';
  const cachedVariantsObsolete =
    listingIsSynced &&
    adapterMode !== 'sandbox' &&
    isDurableCommerceMode(adapterMode) &&
    buyableAvailabilityIds.size > 0 &&
    !listing.record.variants.some(
      (variant) =>
        variant.enabled &&
        buyableAvailabilityIds.has(variant.id) &&
        !isVariantSoldOut(variant, soldOutVariants, madeToOrderVariants),
    );
  const cachedImplicitStockObsolete =
    listingIsSynced &&
    adapterMode !== 'sandbox' &&
    isDurableCommerceMode(adapterMode) &&
    availability !== null &&
    availability.state === 'available' &&
    !projectionReadsSoldOut(availability) &&
    availabilityRows.length === 0 &&
    !listing.record.variants.some(
      (variant) => variant.enabled && !isVariantSoldOut(variant, soldOutVariants, madeToOrderVariants),
    );
  const cachedStockObsolete = cachedVariantsObsolete || cachedImplicitStockObsolete;
  const canonicalRefreshTargetRevision = recordRevisionStale ? projectionTargetRevision : null;
  const canonicalRefreshKey =
    recordRevisionStale && projectionTargetRevision !== null
      ? `${sellerPubky}:${listingId}:rev:${projectionTargetRevision}`
      : cachedVariantsObsolete
        ? `${sellerPubky}:${listingId}:variants:${buyableAvailabilityKey}`
        : cachedImplicitStockObsolete
          ? `${sellerPubky}:${listingId}:stock:available`
          : null;
  const canonicalRefreshAttemptKey =
    canonicalRefreshKey !== null && listing ? `${canonicalRefreshKey}@${listing.record.revision}` : null;

  useEffect(() => {
    refreshGenerationRef.current += 1;
    inFlightRefreshKeyRef.current = null;
    autoAttemptedRefreshKeyRef.current = null;
    setListingRefreshState((prev) => (prev.status === 'idle' ? prev : IDLE_LISTING_REFRESH_STATE));
    setSelectedVariantId('');
    setExplicitChoice((prev) => (prev === null ? prev : null));
    setRemovedChoiceScope((prev) => (prev === null ? prev : null));
    return () => {
      refreshGenerationRef.current += 1;
      inFlightRefreshKeyRef.current = null;
    };
  }, [sellerPubky, listingId]);

  useEffect(() => {
    const variants = listing?.record.variants;
    if (!variants) return;
    if (activeExplicitChoice !== null) {
      const chosen = variants.find(({ id }) => id === activeExplicitChoice.variantId);
      if (
        !chosen ||
        !chosen.enabled ||
        variantIdentityKey(chosen) !== activeExplicitChoice.variantIdentity ||
        (applyServerAvailability && isVariantMissingFromAvailability(chosen.id, availability))
      ) {
        setSelectedVariantId('');
        setExplicitChoice(null);
        setRemovedChoiceScope(listingScope);
      } else if (selectedVariantId !== activeExplicitChoice.variantId) {
        setSelectedVariantId(activeExplicitChoice.variantId);
      }
      return;
    }
    if (removedChoicePrompt) {
      return;
    }
    const present = missingAvailabilityVariants.size
      ? variants.filter((variant) => !missingAvailabilityVariants.has(variant.id))
      : variants;
    const selected = present.find(({ id }) => id === selectedVariantId);
    if (selected?.enabled && !isVariantSoldOut(selected, soldOutVariants, madeToOrderVariants)) {
      return;
    }
    const next =
      firstAvailableVariantId(present, soldOutVariants, madeToOrderVariants) ?? selected?.id ?? present[0]?.id;
    if (next && next !== selectedVariantId) {
      setSelectedVariantId(next);
    } else if (!next && selectedVariantId !== '') {
      setSelectedVariantId('');
    }
  }, [
    activeExplicitChoice,
    applyServerAvailability,
    availability,
    listing,
    listingScope,
    madeToOrderVariants,
    missingAvailabilityVariants,
    removedChoicePrompt,
    selectedVariantId,
    soldOutVariants,
  ]);

  useEffect(() => {
    if (canonicalRefreshKey === null || canonicalRefreshAttemptKey === null) {
      autoAttemptedRefreshKeyRef.current = null;
      setListingRefreshState((prev) => (prev.status === 'idle' ? prev : IDLE_LISTING_REFRESH_STATE));
      return;
    }
    if (autoAttemptedRefreshKeyRef.current === canonicalRefreshAttemptKey) return;
    const expectedVariantIds =
      canonicalRefreshTargetRevision === null && buyableAvailabilityKey.length > 0
        ? new Set(buyableAvailabilityKey.split(','))
        : null;
    const madeToOrderIds = madeToOrderKey.length > 0 ? new Set(madeToOrderKey.split(',')) : new Set<string>();
    startCanonicalListingRefresh({
      sellerPubky,
      listingId,
      targetRevision: canonicalRefreshTargetRevision,
      expectedVariantIds,
      requireBuyableStock: canonicalRefreshTargetRevision === null && cachedImplicitStockObsolete,
      madeToOrderIds,
      expectedGeneration: { writeId: listingWriteId },
      key: canonicalRefreshKey,
      attemptKey: canonicalRefreshAttemptKey,
      generationRef: refreshGenerationRef,
      inFlightKeyRef: inFlightRefreshKeyRef,
      autoAttemptedKeyRef: autoAttemptedRefreshKeyRef,
      setRefreshState: setListingRefreshState,
    });
  }, [
    buyableAvailabilityKey,
    cachedImplicitStockObsolete,
    canonicalRefreshAttemptKey,
    canonicalRefreshKey,
    canonicalRefreshTargetRevision,
    listingId,
    listingWriteId,
    madeToOrderKey,
    sellerPubky,
  ]);

  useEffect(() => {
    pendingPurchaseRef.current = null;
    dialogConnectedCloseRef.current = false;
  }, [sellerPubky, listingId, currentUserPubky]);

  useEffect(() => {
    if (negotiation.isLoading) {
      if (pendingPurchaseRef.current) {
        pendingPurchaseRef.current.refreshStarted = true;
      }
      return;
    }

    if (negotiation.needsSession) {
      const pending = pendingPurchaseRef.current;
      if (pending && pending.refreshStarted && !showSessionRequired) {
        if (pending.source === 'existing-session') {
          pending.source = 'session-dialog';
          pending.refreshStarted = false;
          setShowSessionRequired(true);
        } else {
          pendingPurchaseRef.current = null;
          toast({
            variant: 'error',
            description: negotiation.error ?? ui('unavailableForCheckout'),
          });
        }
      }
      return;
    }

    if (negotiation.error !== null) {
      if (pendingPurchaseRef.current) {
        pendingPurchaseRef.current = null;
        setShowSessionRequired(false);
        toast({
          variant: 'error',
          description:
            negotiation.error === MARKETPLACE_FAILURE_MESSAGES.listingRemoved
              ? productText('thisListingWasRemoved')
              : negotiation.error === 'Transaction service is unavailable.'
                ? ui('transactionUnavailable')
                : ui('unavailableForCheckout'),
        });
      }
      return;
    }

    if (negotiation.projection === null) return;

    setShowSessionRequired(false);
    const pending = pendingPurchaseRef.current;
    if (!pending || region.commerce.checking || !listing) return;

    const activeBuyerPubky = useAuthStore.getState().currentUserPubky ?? currentUserPubky;
    if (
      !activeBuyerPubky ||
      pending.buyerPubky !== activeBuyerPubky ||
      pending.sellerPubky !== sellerPubky ||
      pending.listingId !== listingId
    ) {
      pendingPurchaseRef.current = null;
      return;
    }

    const currentRecord = listing.record;
    if (isOwner) {
      pendingPurchaseRef.current = null;
      toast({ variant: 'error', description: cartText('youCannotBuyYourOwnListing') });
      return;
    }
    if (regionBlocked) {
      pendingPurchaseRef.current = null;
      toast({ variant: 'error', description: region.blockedNotice?.message ?? ui('unavailableForCheckout') });
      return;
    }
    if (adapterMode === 'unavailable' || currentRecord.state !== 'active') {
      pendingPurchaseRef.current = null;
      const unavailableMessage =
        currentRecord.state === 'paused'
          ? ui('pausedNotice')
          : currentRecord.state === 'ended'
            ? checkout('listing_ended')
            : currentRecord.state === 'removed'
              ? productText('thisListingWasRemoved')
              : ui('unavailableForCheckout');
      toast({ variant: 'error', description: unavailableMessage });
      return;
    }
    const currentIsDurable = isDurableCommerceMode(adapterMode);
    const currentProjectionReserved = currentIsDurable && negotiation.projection.state === 'reserved';
    const currentViewerHoldOrder = currentProjectionReserved
      ? findViewerPendingHoldOrder(orders.orders, aggregateId, activeBuyerPubky)
      : null;
    const currentViewerOfferHold =
      currentProjectionReserved && !currentViewerHoldOrder
        ? findViewerAcceptedOfferHold(offers.offers, aggregateId, sessionPubky)
        : null;
    const currentHoldOwnership = classifyReservedHoldOwnership({
      projectionIsReserved: currentProjectionReserved,
      viewerHoldOrder: currentViewerHoldOrder,
      viewerOfferHold: currentViewerOfferHold,
      ordersLoading: orders.isLoading,
      offersLoading: offers.isLoading,
      ordersUnresolved: Boolean(orders.error || orders.needsSession),
      offersUnresolved: Boolean(offers.error || offers.needsSession),
    });
    if (currentHoldOwnership === 'viewer') {
      pendingPurchaseRef.current = null;
      toast({ variant: 'info', description: CHECKOUT_HOLD_COPY.heldForYouCta });
      return;
    }
    if (currentHoldOwnership === 'loading') {
      return;
    }
    if (currentHoldOwnership === 'unresolved') {
      pendingPurchaseRef.current = null;
      toast({ variant: 'error', description: ui('unavailableForCheckout') });
      return;
    }
    if (currentHoldOwnership === 'other_buyer') {
      pendingPurchaseRef.current = null;
      toast({ variant: 'error', description: productText('anotherBuyerIsCurrentlyPayingForThisItemIf') });
      return;
    }
    pendingPurchaseRef.current = null;
    if (currentRecord.digitalLock !== undefined && !sellsLocksItems(adapterMode)) {
      toast({ variant: 'error', description: productText('digitalItemsUnlockedThroughLocksAreNotAvailableIn') });
      return;
    }
    if (currentIsDurable && !listingIsSynced) {
      toast({ variant: 'error', description: ui('unavailableForCheckout') });
      return;
    }
    if (projectionReadsSoldOut(negotiation.projection)) {
      toast({ variant: 'error', description: ui('selectedVariantSoldOut') });
      return;
    }
    if (isVariantMissingFromAvailability(pending.variantId, negotiation.projection)) {
      setSelectedVariantId('');
      setExplicitChoice(null);
      setRemovedChoiceScope(listingScope);
      toast({ variant: 'error', description: checkout('variant_unknown_variant') });
      return;
    }
    if (currentIsDurable && negotiation.projection.listingRevision > currentRecord.revision) {
      toast({ variant: 'error', description: ui('listingChanged') });
      return;
    }
    const requestedVariant = currentRecord.variants.find(({ id }) => id === pending.variantId);
    if (!requestedVariant || !requestedVariant.enabled) {
      setSelectedVariantId('');
      setExplicitChoice(null);
      setRemovedChoiceScope(listingScope);
      toast({ variant: 'error', description: ui('noAvailableVariantToBuy') });
      return;
    }
    if (variantIdentityKey(requestedVariant) !== pending.variantIdentity) {
      setSelectedVariantId('');
      setExplicitChoice(null);
      setRemovedChoiceScope(listingScope);
      toast({ variant: 'error', description: checkout('variant_unknown_variant') });
      return;
    }
    if (isVariantSoldOut(requestedVariant, soldOutVariants, madeToOrderVariants)) {
      toast({ variant: 'error', description: ui('selectedVariantSoldOut') });
      return;
    }
    const requestedIdentity = variantIdentityKey(requestedVariant);
    setExplicitChoice({
      scope: listingScope,
      variantId: requestedVariant.id,
      variantIdentity: requestedIdentity,
    });
    void cart.add(`${currentRecord.ownerPubky}:${currentRecord.listingId}`, requestedVariant.id, 1, requestedIdentity);
  }, [
    adapterMode,
    aggregateId,
    cart,
    cartText,
    checkout,
    currentUserPubky,
    isOwner,
    listing,
    listingId,
    listingIsSynced,
    listingScope,
    madeToOrderVariants,
    negotiation.error,
    negotiation.isLoading,
    negotiation.needsSession,
    negotiation.projection,
    offers.error,
    offers.isLoading,
    offers.needsSession,
    offers.offers,
    orders.error,
    orders.isLoading,
    orders.needsSession,
    orders.orders,
    productText,
    region.blockedNotice,
    region.commerce.checking,
    regionBlocked,
    sellerPubky,
    sessionPubky,
    showSessionRequired,
    soldOutVariants,
    ui,
  ]);

  useEffect(() => {
    if (!auctionEndsAt) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [auctionEndsAt]);

  if (listing === undefined || shop === undefined || (!listing && !isFetchSettled && !fetchErrorKey)) {
    return (
      <MarketplaceContentLayout className="marketplace-surface font-medium">
        <Container overrideDefaults className="w-full">
          <MarketplaceListingDetailSkeleton />
        </Container>
      </MarketplaceContentLayout>
    );
  }

  if (!listing || fetchErrorKey) {
    return (
      <MarketplaceContentLayout className="marketplace-surface font-medium">
        <Container className="min-h-96 items-center justify-center px-6 text-center">
          <Store className="mb-4 size-12 text-muted-foreground" />
          <Heading level={1} size="lg">
            {ui('listingUnavailable')}
          </Heading>
          <Typography as="p" className="mt-2 text-muted-foreground">
            {negotiation.listingRemoved || fetchErrorKey === 'removed'
              ? productText('thisListingWasRemoved')
              : ui(fetchErrorKey ?? 'thisListingIsNoLongerInTheLocal')}
          </Typography>
          <Button asChild className="mt-6 rounded-full">
            <Link href={getMarketplaceHomeRoute(storeState)} overrideDefaults>
              {storeMode ? ui('backToShop') : ui('backToMarket')}
            </Link>
          </Button>
        </Container>
      </MarketplaceContentLayout>
    );
  }

  const record = listing.record;
  const presentVariants = missingAvailabilityVariants.size
    ? record.variants.filter((variant) => !missingAvailabilityVariants.has(variant.id))
    : record.variants;
  const explicitChoiceRemoved =
    activeExplicitChoice !== null &&
    (() => {
      const chosen = record.variants.find(({ id }) => id === activeExplicitChoice.variantId);
      return (
        !chosen ||
        !chosen.enabled ||
        variantIdentityKey(chosen) !== activeExplicitChoice.variantIdentity ||
        (applyServerAvailability && isVariantMissingFromAvailability(chosen.id, availability))
      );
    })();
  const needsVariantReselection = removedChoicePrompt || explicitChoiceRemoved;
  const defaultVariantId = firstAvailableVariantId(presentVariants, soldOutVariants, madeToOrderVariants);
  const selectedVariant = needsVariantReselection
    ? undefined
    : (presentVariants.find(({ id }) => id === selectedVariantId) ??
      (defaultVariantId ? presentVariants.find(({ id }) => id === defaultVariantId) : undefined) ??
      presentVariants[0]);
  const price = record.sale.format === 'fixed_price' ? record.sale.unitPrice : record.sale.startingPrice;
  const displayPrice =
    negotiation.projection?.auction?.currentPrice ?? commerceVariantUnitPrice(record, selectedVariant) ?? price;
  // The methods the service sells this listing by (digital delivery design
  // §6 A1–A3). A Locks listing publishes digital delivery only.
  const methods = commerceListingFulfillmentMethods(record.fulfillmentMethods);
  const offersDigital = methods.includes('digital');
  const shipsItem = methods.includes('shipping');
  // Offers settle through shipping or pickup (§6 B7, B8): a digital listing
  // with neither takes no offers.
  const offersPhysical = shipsItem || methods.includes('pickup');
  const offersDigitalOnly = offersDigital && !offersPhysical;
  const shipping = listingShippingInfo(record, methods, zoneShipping, displayPrice, displayLocale, shippingText);
  const sellerDisplayName = shop?.record.name ?? `${sellerPubky.slice(0, 10)}…`;
  const shipsToCountries = shopShipsToCountries(shop?.record);
  const recordQuantity = record.variants.reduce(
    (total, variant) => total + (variant.enabled ? variant.quantity : 0),
    0,
  );
  const isDurable = isDurableCommerceMode(adapterMode);
  const projectionIsReserved = isDurable && negotiation.projection?.state === 'reserved';
  const viewerHoldOrder = projectionIsReserved
    ? findViewerPendingHoldOrder(orders.orders, aggregateId, currentUserPubky)
    : null;
  const viewerOfferHold =
    projectionIsReserved && !viewerHoldOrder
      ? findViewerAcceptedOfferHold(offers.offers, aggregateId, sessionPubky)
      : null;
  const holdOwnership = classifyReservedHoldOwnership({
    projectionIsReserved,
    viewerHoldOrder,
    viewerOfferHold,
    ordersLoading: orders.isLoading,
    offersLoading: offers.isLoading,
    ordersUnresolved: Boolean(orders.error || orders.needsSession),
    offersUnresolved: Boolean(offers.error || offers.needsSession),
  });
  const projectionIsSoldOut = negotiation.projection !== null && projectionReadsSoldOut(negotiation.projection);
  const publicStockIsSoldOut =
    negotiation.projection === null && publicStock !== null && projectionReadsSoldOut(publicStock);
  const availabilityPending = isDurable && negotiation.isLoading;
  const availabilityNeedsSession = isDurable && negotiation.needsSession;
  const publicAvailabilityPending = availabilityNeedsSession && publicAvailability.isPending;
  const initialAvailabilityPending = listingIsSynced && (availabilityPending || publicAvailabilityPending);
  const isSoldOut = isDurable
    ? ownerViewingStagedListing
      ? recordQuantity <= 0 && madeToOrderVariants.size === 0
      : projectionIsSoldOut || publicStockIsSoldOut
    : (listing.purchasableQuantity ?? recordQuantity) <= 0;
  const listingSoldOut =
    isSoldOut ||
    (canonicalRefreshKey === null &&
      !initialAvailabilityPending &&
      everyOfferedVariantSoldOut(presentVariants, soldOutVariants, madeToOrderVariants));
  const selectedMadeToOrder = selectedVariant !== undefined && madeToOrderVariants.has(selectedVariant.id);
  const isPurchasable = record.state === 'active';
  const locksItemUnavailable = record.digitalLock !== undefined && !sellsLocksItems(adapterMode);
  const sessionPending = isAuthPending || (isDurable && isMarketplaceSessionRestoring);
  // Without a session the projection is unreadable, so another buyer's hold
  // comes from the public availability read instead.
  const publicHold = availabilityNeedsSession && publicStock?.state === 'reserved';
  const reservationNotice =
    holdOwnership === 'loading'
      ? ui('checkingReservationHold')
      : holdOwnership === 'unresolved'
        ? ui('reservationHoldUnresolved')
        : holdOwnership === 'other_buyer' || publicHold
          ? productText('anotherBuyerIsCurrentlyPayingForThisItemIf')
          : null;
  const availabilityReady =
    !isDurable || (!availabilityPending && !availabilityNeedsSession && negotiation.projection !== null);
  const canonicalRefreshFailed =
    canonicalRefreshKey !== null &&
    listingRefreshState.status === 'failed' &&
    listingRefreshState.key === canonicalRefreshKey;
  const canonicalRefreshPending = canonicalRefreshKey !== null && !canonicalRefreshFailed;
  const buyBusy =
    sessionPending ||
    availabilityPending ||
    publicAvailabilityPending ||
    canonicalRefreshPending ||
    region.commerce.checking;
  const selectedVariantUnavailable =
    !selectedVariant ||
    !selectedVariant.enabled ||
    isVariantMissingFromAvailability(selectedVariant.id, availability) ||
    isVariantSoldOut(selectedVariant, soldOutVariants, madeToOrderVariants);
  const stagedUnconfirmedForBuyer = !isOwner && isDurable && !listingIsSynced;
  const buyDisabled =
    regionBlocked ||
    locksItemUnavailable ||
    buyBusy ||
    recordRevisionStale ||
    cachedStockObsolete ||
    stagedUnconfirmedForBuyer ||
    isOwner ||
    adapterMode === 'unavailable' ||
    !isPurchasable ||
    isSoldOut ||
    selectedVariantUnavailable ||
    (availabilityNeedsSession ? publicHold : !availabilityReady || projectionIsReserved);
  const buyReady = !buyDisabled;
  const stateNotice =
    record.state === 'paused'
      ? ui('pausedNotice')
      : record.state === 'ended'
        ? checkout('listing_ended')
        : record.state === 'removed'
          ? productText('thisListingWasRemoved')
          : null;
  let projectionNotice = negotiation.error;
  if (projectionNotice === MARKETPLACE_FAILURE_MESSAGES.claimListingUnavailable) {
    projectionNotice =
      auctionPhase === 'ended' ? productText('thisAuctionIsNoLongerOpenForBidding') : ui('unavailableForCheckout');
  } else if (projectionNotice === MARKETPLACE_FAILURE_MESSAGES.listingRemoved) {
    projectionNotice = productText('thisListingWasRemoved');
  } else if (projectionNotice === 'Transaction service is unavailable.') {
    projectionNotice = ui('transactionUnavailable');
  }
  const revealSessionRequired = () => setShowSessionRequired(true);
  const beginPurchaseAuth = () => {
    requireAuth(revealSessionRequired);
  };
  const triggerPendingPurchaseRefresh = () => {
    const failPendingPurchase = () => {
      if (!pendingPurchaseRef.current) return;
      pendingPurchaseRef.current = null;
      setShowSessionRequired(false);
      toast({ variant: 'error', description: ui('unavailableForCheckout') });
    };
    try {
      const result: unknown = negotiation.refresh();
      if (result instanceof Promise) {
        void result.catch(failPendingPurchase);
      }
    } catch {
      failPendingPurchase();
    }
  };
  const onSessionConnected = () => {
    dialogConnectedCloseRef.current = true;
    setShowSessionRequired(false);
    const pending = pendingPurchaseRef.current;
    const storeSession = useCommerceStore.getState().marketplaceSession;
    const activeBuyerPubky = useAuthStore.getState().currentUserPubky ?? currentUserPubky;
    // When connecting wrote a new marketplaceSession for this buyer,
    // useMarketplaceProjection's session scope change already starts (or has
    // already started) the authenticated projection read. Calling refresh() on
    // top would discard that in-flight response and start a third request.
    const sessionReloadAlreadyDriven =
      storeSession !== null &&
      storeSession.pubky === activeBuyerPubky &&
      (storeSession !== marketplaceSession ||
        (!negotiation.needsSession && (pending === null || storeSession !== pending.queuedSession)));
    if (sessionReloadAlreadyDriven) {
      return;
    }
    triggerPendingPurchaseRefresh();
  };
  const handleSelectVariant = (variantId: string) => {
    setSelectedVariantId(variantId);
    const chosen = record.variants.find(({ id }) => id === variantId);
    setExplicitChoice(chosen ? { scope: listingScope, variantId, variantIdentity: variantIdentityKey(chosen) } : null);
    setRemovedChoiceScope(null);
  };
  const triggerCanonicalListingRefresh = (overrideTargetRevision?: number) => {
    if (!listingIsSynced) return;
    const targetRevision = overrideTargetRevision ?? canonicalRefreshTargetRevision;
    const expectedVariantIds =
      targetRevision === null && buyableAvailabilityIds.size > 0 ? buyableAvailabilityIds : null;
    const requireBuyableStock = targetRevision === null && expectedVariantIds === null && cachedImplicitStockObsolete;
    const key =
      targetRevision !== null
        ? `${sellerPubky}:${listingId}:rev:${targetRevision}`
        : (canonicalRefreshKey ??
          (buyableAvailabilityKey.length > 0
            ? `${sellerPubky}:${listingId}:variants:${buyableAvailabilityKey}`
            : `${sellerPubky}:${listingId}:stock:available`));
    startCanonicalListingRefresh({
      sellerPubky,
      listingId,
      targetRevision,
      expectedVariantIds,
      requireBuyableStock,
      madeToOrderIds: madeToOrderVariants,
      expectedGeneration: { writeId: listingWriteId },
      key,
      attemptKey: `${key}@${record.revision}`,
      generationRef: refreshGenerationRef,
      inFlightKeyRef: inFlightRefreshKeyRef,
      autoAttemptedKeyRef: autoAttemptedRefreshKeyRef,
      setRefreshState: setListingRefreshState,
    });
  };
  const addSelectedVariantToCart = () => {
    if (isOwner) {
      toast({ variant: 'error', description: cartText('youCannotBuyYourOwnListing') });
      return;
    }
    if (locksItemUnavailable) {
      toast({ variant: 'error', description: productText('digitalItemsUnlockedThroughLocksAreNotAvailableIn') });
      return;
    }
    if (stagedUnconfirmedForBuyer) {
      toast({ variant: 'error', description: ui('unavailableForCheckout') });
      return;
    }
    if (!selectedVariant || !selectedVariant.enabled) {
      toast({ variant: 'error', description: ui('noAvailableVariantToBuy') });
      return;
    }
    if (isVariantMissingFromAvailability(selectedVariant.id, availability)) {
      if (
        adapterMode !== 'sandbox' &&
        isDurable &&
        negotiation.projection &&
        negotiation.projection.listingRevision > record.revision
      ) {
        triggerCanonicalListingRefresh(negotiation.projection.listingRevision);
      }
      toast({ variant: 'error', description: checkout('variant_unknown_variant') });
      return;
    }
    if (isDurable && negotiation.projection && negotiation.projection.listingRevision > record.revision) {
      if (adapterMode !== 'sandbox') {
        triggerCanonicalListingRefresh(negotiation.projection.listingRevision);
      }
      toast({ variant: 'error', description: ui('listingChanged') });
      return;
    }
    if (isVariantSoldOut(selectedVariant, soldOutVariants, madeToOrderVariants)) {
      toast({ variant: 'error', description: ui('selectedVariantSoldOut') });
      return;
    }
    const selectedIdentity = variantIdentityKey(selectedVariant);
    setExplicitChoice({
      scope: listingScope,
      variantId: selectedVariant.id,
      variantIdentity: selectedIdentity,
    });
    void cart.add(`${record.ownerPubky}:${record.listingId}`, selectedVariant.id, 1, selectedIdentity);
  };
  const beginPurchase = () => {
    requireAuth(() => {
      if (isOwner) {
        toast({ variant: 'error', description: cartText('youCannotBuyYourOwnListing') });
        return;
      }
      if (locksItemUnavailable) {
        toast({ variant: 'error', description: productText('digitalItemsUnlockedThroughLocksAreNotAvailableIn') });
        return;
      }
      if (stagedUnconfirmedForBuyer) {
        toast({ variant: 'error', description: ui('unavailableForCheckout') });
        return;
      }
      if (!selectedVariant || !selectedVariant.enabled) {
        toast({ variant: 'error', description: ui('noAvailableVariantToBuy') });
        return;
      }
      if (isVariantMissingFromAvailability(selectedVariant.id, availability)) {
        toast({ variant: 'error', description: checkout('variant_unknown_variant') });
        return;
      }
      if (isVariantSoldOut(selectedVariant, soldOutVariants, madeToOrderVariants)) {
        toast({ variant: 'error', description: ui('selectedVariantSoldOut') });
        return;
      }
      const activeBuyerPubky = useAuthStore.getState().currentUserPubky ?? currentUserPubky;
      if (!activeBuyerPubky) return;
      const selectedIdentity = variantIdentityKey(selectedVariant);
      setExplicitChoice({ scope: listingScope, variantId: selectedVariant.id, variantIdentity: selectedIdentity });
      const hasExistingSession = Boolean(MarketplaceSessionService.getActiveSession());
      pendingPurchaseRef.current = {
        buyerPubky: activeBuyerPubky,
        sellerPubky,
        listingId,
        variantId: selectedVariant.id,
        variantIdentity: selectedIdentity,
        source: hasExistingSession ? 'existing-session' : 'session-dialog',
        refreshStarted: false,
        queuedSession: marketplaceSession,
      };
      dialogConnectedCloseRef.current = false;
      if (hasExistingSession) {
        // The session is already restored while this render's projection still
        // reports needsSession; refresh and let the unified completion effect
        // validate the requested variant once the fresh projection settles.
        triggerPendingPurchaseRefresh();
        return;
      }
      revealSessionRequired();
    });
  };

  return (
    <MarketplaceContentLayout
      hasGradientBackground={false}
      className="marketplace-surface pb-28 font-medium lg:pb-16"
      classNameWrapperContent="overflow-visible lg:overflow-visible"
    >
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <MarketplaceSectionNav className="mb-0 after:h-16" />
        <div className="flex w-full items-center justify-between gap-2">
          <Link
            href={getMarketplaceHomeRoute(storeState)}
            overrideDefaults
            className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4" />
            {storeMode ? ui('backToShop') : ui('backToResults')}
          </Link>
          {cart.itemCount > 0 && (
            <Link
              href={MARKETPLACE_ROUTES.CART}
              overrideDefaults
              data-cy="marketplace-listing-cart-link"
              className="inline-flex items-center gap-2 rounded-full border border-border/60 px-3 py-1.5 text-sm text-foreground transition-colors hover:border-brand/40 hover:text-brand"
            >
              <ShoppingCart className="size-4" />
              {ui('cart')}
              <Badge variant="secondary" className="px-1.5">
                {cart.itemCount}
              </Badge>
            </Link>
          )}
        </div>

        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(360px,0.8fr)] lg:grid-rows-[auto_1fr]">
          <MarketplaceMediaGallery
            media={record.media}
            categoryId={record.categoryId}
            saleFormat={record.sale.format}
            auctionPhase={auctionPhase ?? undefined}
          />

          <div className="flex min-w-0 flex-col gap-5 lg:col-start-2 lg:row-span-2 lg:row-start-1">
            {isOwner && (
              <MarketplaceListingOwnerPanel
                record={record}
                registrationStatus={listing.registration_status}
                projection={negotiation.projection}
                auctionPhase={auctionPhase ?? undefined}
              />
            )}
            {stateNotice && (
              <div
                role="status"
                className="rounded-md border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-notice-foreground"
              >
                {stateNotice}
              </div>
            )}
            <div>
              <div className="mb-3 flex flex-wrap gap-2">
                <Badge variant="secondary">{formatCommerceCondition(record.condition, listingText)}</Badge>
                {shipping.badge ? (
                  <>
                    <Badge variant="secondary">{shipping.text}</Badge>
                    {methods.includes('pickup') && <MarketplaceFulfillmentBadge methods={['pickup']} />}
                  </>
                ) : (
                  !offersDigital && <MarketplaceFulfillmentBadge methods={methods} />
                )}
                {offersDigital && (
                  <Badge variant="secondary" data-testid="marketplace-listing-digital-badge">
                    {digitalDeliveryBadgeLabel(negotiation.projection?.digitalDelivery ?? null)}
                  </Badge>
                )}
                {isSoldOut && record.sale.format === 'fixed_price' && <Badge variant="outline">{ui('soldOut')}</Badge>}
                {!isSoldOut && selectedMadeToOrder && record.sale.format === 'fixed_price' && (
                  <Badge variant="secondary" data-testid="marketplace-listing-made-to-order">
                    {productText('madeToOrder')}
                  </Badge>
                )}
                {shop?.record.vacationMode && (
                  <Badge variant="outline" className="border-amber-500/50 bg-amber-500/10 text-warning-foreground">
                    <PlaneTakeoff className="mr-1 size-3" />
                    {ui('sellerOnVacation')}
                  </Badge>
                )}
                {adapterMode === 'sandbox' && <Badge variant="outline">{ui('sandboxNoRealFunds')}</Badge>}
              </div>
              <Heading level={1} size="xl" className="text-3xl leading-none sm:text-5xl sm:leading-none">
                {record.title}
              </Heading>
              {listingRating !== undefined && listingRating !== 'unavailable' && (
                <div className="mt-2" data-testid="marketplace-listing-rating">
                  {reviews.filterSummary !== null ? (
                    <MarketplaceReviewFilterRating summary={reviews.filterSummary} />
                  ) : listingRating !== null && listingRating.count > 0 ? (
                    <MarketplaceSnippetRating snippet={listingRating} emptyClassName="text-sm text-muted-foreground" />
                  ) : (
                    <Typography as="p" className="text-sm text-muted-foreground">
                      {ui('noRatingYet')}
                    </Typography>
                  )}
                </div>
              )}
              <Typography as="p" className="mt-1 text-3xl font-bold text-brand">
                {record.sale.format === 'auction'
                  ? negotiation.projection?.auction?.bidCount
                    ? auctionStatus === 'sold'
                      ? ui('finalBid') + ' '
                      : ui('currentBid') + ' '
                    : ui('startingBid') + ' '
                  : ''}
                {formatCommerceMoney(displayPrice, displayLocale)}
              </Typography>
              <MarketplaceIndicativePrice
                money={displayPrice}
                className="text-base font-medium text-muted-foreground"
              />
              {!shipping.badge && (
                <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                  {shipping.text}
                </Typography>
              )}
              {shipsItem && shipsToCountries && zoneShipping.status === 'none' && (
                <Typography
                  as="p"
                  className="mt-1 text-sm text-muted-foreground"
                  data-testid="marketplace-listing-ships-to"
                >
                  {shippingText('shipsTo', { countries: formatShipsToCountries(shipsToCountries, displayLocale) })}
                </Typography>
              )}
              {negotiation.projection?.auction && (
                <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                  {negotiation.projection.auction.bidCount}{' '}
                  {negotiation.projection.auction.bidCount === 1 ? ui('bid') : ui('bids')}
                </Typography>
              )}
              <MarketplacePaymentMethodBadges
                methods={paymentBadges}
                className="mt-3"
                testId="marketplace-listing-payment-methods"
              />
            </div>

            {(record.variants.length > 1 || needsVariantReselection) && (
              <MarketplaceVariantPicker
                record={record}
                selectedVariantId={selectedVariant?.id}
                onSelect={handleSelectVariant}
                soldOutVariantIds={soldOutVariants}
                madeToOrderVariantIds={madeToOrderVariants}
                unavailableVariantIds={missingAvailabilityVariants}
                placeholder={needsVariantReselection ? ui('chooseOptionPlaceholder') : undefined}
              />
            )}
            {needsVariantReselection && (
              <Typography
                as="p"
                role="alert"
                data-testid="marketplace-listing-variant-reselect-notice"
                className="text-sm text-warning-foreground"
              >
                {ui('selectedOptionNoLongerAvailableChooseAgain')}
              </Typography>
            )}

            {record.digitalLock && <MarketplaceDigitalDeliveryNotice adapterMode={adapterMode} />}

            {record.sale.format === 'auction' && (
              <MarketplaceAuctionPanel
                sellerPubky={sellerPubky}
                listingId={listingId}
                auction={negotiation.projection?.auction ?? null}
                scheduledEndsAt={record.sale.endsAt ?? null}
                isSignedIn={Boolean(currentUserPubky)}
                auctionPhase={auctionPhase ?? undefined}
              />
            )}

            <div className="flex flex-wrap items-center gap-2" data-surface="marketplace-listing-purchase">
              {record.sale.format === 'auction' && zoneShipping.status !== 'none' ? (
                <Typography as="p" className="text-sm text-muted-foreground" data-testid="zone-priced-auction-notice">
                  {ui('shippingOnThisAuctionIsPricedByDestination')}
                </Typography>
              ) : record.sale.format === 'auction' && !locksItemUnavailable ? (
                <div className="[&_[data-slot=button]]:border-brand [&_[data-slot=button]]:bg-brand [&_[data-slot=button]]:text-brand-foreground [&_[data-slot=button]:hover]:bg-brand/90">
                  <MarketplaceBidDialog
                    aggregateId={aggregateId}
                    projection={negotiation.projection}
                    priceAsset={price}
                    isOwner={isOwner}
                    isSessionRequired={negotiation.needsSession}
                    onSessionRequired={revealSessionRequired}
                    onAccepted={negotiation.refresh}
                    auctionPhase={auctionPhase ?? undefined}
                    regionHeld={region.commerce.held}
                  />
                </div>
              ) : (
                <>
                  {viewerHoldOrder && !region.commerce.held && !locksItemUnavailable ? (
                    <Button asChild size="default" className="w-fit rounded-full">
                      <Link
                        href={getMarketplaceCheckoutRoute(viewerHoldOrder.orderId)}
                        overrideDefaults
                        data-cy="marketplace-listing-held-for-you"
                        data-buy-ready="true"
                      >
                        {ui('buy')}
                      </Link>
                    </Button>
                  ) : viewerOfferHold && !region.commerce.held && !locksItemUnavailable ? (
                    <Button asChild size="default" className="w-fit rounded-full">
                      <Link
                        href={getMarketplaceOfferCheckoutRoute(viewerOfferHold.offerId)}
                        overrideDefaults
                        data-cy="marketplace-listing-held-for-you-offer"
                        data-buy-ready="true"
                      >
                        {ui('buy')}
                      </Link>
                    </Button>
                  ) : listingSoldOut ? (
                    <Button
                      size="default"
                      className="w-fit rounded-full"
                      disabled
                      data-cy="marketplace-listing-sold-out"
                    >
                      {productText('soldOut')}
                    </Button>
                  ) : (
                    <Button
                      size="default"
                      className="w-fit rounded-full"
                      disabled={buyDisabled}
                      aria-busy={buyBusy}
                      data-buy-ready={String(buyReady)}
                      onClick={availabilityNeedsSession ? beginPurchase : addSelectedVariantToCart}
                    >
                      {buyBusy ? (
                        <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      ) : (
                        <ShoppingCart className="size-4" aria-hidden="true" />
                      )}
                      {ui('buy')}
                    </Button>
                  )}
                  {reservationNotice && (
                    <Typography as="p" className="w-full text-sm text-muted-foreground">
                      {reservationNotice}
                    </Typography>
                  )}
                  {publicHold && !isOwner && (
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto w-full justify-start p-0 text-sm"
                      data-cy="marketplace-listing-hold-owner-check"
                      onClick={beginPurchaseAuth}
                    >
                      {productText('isThisYourHoldApprovePurchasesToCheck')}
                    </Button>
                  )}
                  {record.sale.format === 'fixed_price' &&
                    isPurchasable &&
                    commerceListingTakesOffers(record) &&
                    !viewerOfferHold &&
                    !listingSoldOut &&
                    !stagedUnconfirmedForBuyer && (
                      <MarketplaceOfferDialog
                        aggregateId={aggregateId}
                        expectedRevision={negotiation.projection?.serverRevision ?? null}
                        priceAsset={price}
                        askingPrice={record.sale.unitPrice}
                        isSessionRequired={negotiation.needsSession}
                        onSessionRequired={revealSessionRequired}
                        onAccepted={negotiation.refresh}
                        isOwner={isOwner}
                        regionHeld={region.commerce.held}
                        holdDisabled={projectionIsReserved || publicHold || regionRefused}
                        holdLabel={
                          holdOwnership === 'viewer'
                            ? CHECKOUT_HOLD_COPY.heldForYouCta
                            : holdOwnership === 'other_buyer' || publicHold
                              ? CHECKOUT_HOLD_COPY.heldWhileAnotherPays
                              : undefined
                        }
                      />
                    )}
                  {record.sale.format === 'fixed_price' &&
                    record.sale.acceptsOffers &&
                    offersDigital &&
                    (offersDigitalOnly || commerceListingTakesOffers(record)) && (
                      <Typography
                        as="p"
                        className="w-full text-sm text-muted-foreground"
                        data-testid="marketplace-listing-digital-offer-note"
                      >
                        {offersDigitalOnly
                          ? productText('offersArenTAvailableOnDigitalItemsYet')
                          : shipsItem
                            ? productText('offersBuyTheShippedVersion')
                            : productText('offersBuyThePickupVersion')}
                      </Typography>
                    )}
                </>
              )}
              <Button
                size="icon"
                variant="secondary"
                className="size-10 rounded-full"
                aria-label={favorite.isFavorite ? ui('removeFromWatchlist') : ui('addToWatchlist')}
                aria-pressed={favorite.isFavorite}
                disabled={favorite.isMutating}
                onClick={favorite.toggle}
              >
                {record.sale.format === 'auction' ? (
                  <Bell className={favorite.isFavorite ? 'fill-brand text-brand' : ''} />
                ) : (
                  <Heart className={favorite.isFavorite ? 'fill-brand text-brand' : ''} />
                )}
              </Button>
              {!storeMode && (
                <Button asChild size="icon" variant="secondary" className="size-10 rounded-full">
                  <a
                    href={getSocialHostUrl(
                      '/share?' +
                        new URLSearchParams({
                          url: new URL(
                            withPublicPath(getMarketplaceListingRoute(record.ownerPubky, record.listingId)),
                            shareOrigin ?? (typeof window === 'undefined' ? getDefaultUrl() : window.location.origin),
                          ).href,
                        }),
                    )}
                    target="_top"
                    aria-label={ui('shareListingOnPubky')}
                  >
                    <Share2 />
                  </a>
                </Button>
              )}
            </div>
            {adapterMode === 'unavailable' && (
              <Typography as="p" className="text-center text-sm text-muted-foreground">
                {ui('transactionsAreDisabledInThisDeployment')}
              </Typography>
            )}
            {isTransactionalCommerceMode(adapterMode) && (
              <MarketplaceSessionConnectDialog
                open={showSessionRequired}
                onOpenChange={(open) => {
                  if (open) {
                    dialogConnectedCloseRef.current = false;
                  } else if (dialogConnectedCloseRef.current) {
                    dialogConnectedCloseRef.current = false;
                  } else {
                    pendingPurchaseRef.current = null;
                  }
                  setShowSessionRequired(open);
                }}
                hideTrigger
                onConnected={onSessionConnected}
              />
            )}
            {stagedUnconfirmedForBuyer && !listingSoldOut && (
              <Typography
                as="p"
                role="alert"
                data-testid="marketplace-listing-staged-unconfirmed-notice"
                className="text-center text-sm text-warning-foreground"
              >
                {ui('unavailableForCheckout')}
              </Typography>
            )}
            {isTransactionalCommerceMode(adapterMode) && negotiation.error && !negotiation.needsSession && (
              <Typography as="p" role="alert" className="text-center text-sm text-warning-foreground">
                {projectionNotice}
              </Typography>
            )}
            {canonicalRefreshFailed && canonicalRefreshKey !== null && (
              <div
                role="alert"
                data-testid="marketplace-listing-refresh-failed"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-warning-foreground"
              >
                <Typography as="p" className="text-sm text-warning-foreground">
                  {ui('listingChangedRefreshFailed')}
                </Typography>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="rounded-full"
                  onClick={() => triggerCanonicalListingRefresh()}
                >
                  {ui('retryListingRefresh')}
                </Button>
              </div>
            )}
            {!isOwner && (
              <RegionAvailabilityNotice
                region={region}
                testIdPrefix="marketplace-listing"
                blocked={region.blockedNotice}
              />
            )}
            <Card className="rounded-md p-0">
              <CardContent className="flex flex-col gap-3 p-6">
                <div className="min-w-0 flex-1 sm:min-w-[12rem]">
                  <MarketplaceSellerIdentity
                    variant="card"
                    sellerPubky={sellerPubky}
                    displayName={sellerDisplayName}
                    avatarUrl={shopAvatarUrl}
                    avatarAlt={`${shop?.record.name ?? 'Shop'} avatar`}
                  />
                  <div className="mt-2 flex items-center gap-2">
                    <SellerStatusBadge declaration={declaration} />
                    <SellerSaleTerms declaration={declaration} />
                  </div>
                  {isOwner && !shop && (
                    <Typography as="p" className="mt-2 text-sm text-muted-foreground">
                      {ui('youHavenTCreatedAStorefrontYetBuyers')}
                    </Typography>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {isOwner && !shop ? (
                    <Button asChild size="sm" className="rounded-full">
                      <Link href={MARKETPLACE_ROUTES.MY_SHOP} overrideDefaults>
                        {ui('setUpYourStorefront')}
                      </Link>
                    </Button>
                  ) : (
                    <Button asChild variant="secondary" size="sm" className="rounded-full">
                      <Link href={getMarketplaceShopRoute(sellerPubky)} overrideDefaults>
                        <Store className="size-4" aria-hidden="true" />
                        {ui('viewStorefront')}
                      </Link>
                    </Button>
                  )}
                  <ChatEntryButton
                    peerPubky={sellerPubky}
                    context={{ listingId }}
                    label={productText('messageSeller')}
                    className="rounded-full"
                    dataTestId="marketplace-listing-message-seller"
                  />
                  {!isOwner && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="rounded-full text-muted-foreground"
                      data-testid="marketplace-listing-report"
                      onClick={() => (storeMode ? setReportOpen(true) : requireAuth(() => setReportOpen(true)))}
                    >
                      <Flag className="size-4" aria-hidden="true" />
                      {ui('reportListing')}
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
            {/* Reports in the Market go to its support desk, which a store does not reach. */}
            {!isOwner &&
              (storeMode ? (
                <StoreReportListingDialog
                  open={reportOpen}
                  onOpenChange={setReportOpen}
                  sellerPubky={sellerPubky}
                  listingId={listingId}
                />
              ) : (
                <DialogReportPost open={reportOpen} onOpenChange={setReportOpen} listing={{ sellerPubky, listingId }} />
              ))}
            <section aria-label={ui('fulfillmentAndListingInformation')} className="flex min-w-0 flex-col gap-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <MarketplaceListingSpecifics record={record} />
                {(shipsItem || methods.includes('pickup')) && (
                  <div className="flex items-start gap-3 rounded-md bg-card p-6 text-card-foreground shadow-sm [.light_&]:shadow-none">
                    <MapPin className="size-5 shrink-0 text-brand" aria-hidden="true" />
                    <div className="flex min-w-0 flex-col gap-1">
                      <Typography as="p" className="text-sm leading-5 font-semibold">
                        {shipsItem ? ui('shipsFrom') : ui('pickupLocation')}
                      </Typography>
                      <Typography as="p" className="text-sm leading-5 font-medium text-muted-foreground">
                        {record.location.region ? `${record.location.region}, ` : ''}
                        {record.location.countryCode}
                      </Typography>
                    </div>
                  </div>
                )}
                <details className="group/signature rounded-md bg-card text-card-foreground shadow-sm [.light_&]:shadow-none">
                  <summary className="flex cursor-pointer list-none items-start gap-3 rounded-md p-5 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                    <ShieldCheck className="size-5 shrink-0 text-brand" aria-hidden="true" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <Typography as="p" className="text-sm leading-5 font-semibold">
                        {ui('ownerSigned')}
                      </Typography>
                      <Typography as="p" className="text-sm leading-5 font-medium text-muted-foreground">
                        {ui('revision')} {record.revision}
                      </Typography>
                    </div>
                    <ChevronDown
                      className="size-4 shrink-0 self-center text-muted-foreground transition-transform group-open/signature:rotate-180 motion-reduce:transition-none"
                      aria-hidden="true"
                    />
                  </summary>
                  <p className="px-5 pb-5 text-sm leading-5 font-medium text-muted-foreground">
                    {ui('signedByTheListingOwnerThisDoesNot')}
                  </p>
                </details>
                {record.package && (
                  <div className="flex items-start gap-3 rounded-md bg-card p-6 text-card-foreground shadow-sm [.light_&]:shadow-none">
                    <Package className="size-5 shrink-0 text-brand" aria-hidden="true" />
                    <div className="flex min-w-0 flex-col gap-1">
                      <Typography as="p" className="text-sm leading-5 font-semibold">
                        {ui('package')}
                      </Typography>
                      <Typography as="p" className="text-sm leading-5 font-medium text-muted-foreground">
                        {formatWeight(record.package.weightGrams, measurementSystem)} ·{' '}
                        {formatPackageDimensions(record.package, measurementSystem).replace(/ ([^ ]+)$/, '\u00a0$1')}
                      </Typography>
                    </div>
                  </div>
                )}
                {record.tags.length > 0 && (
                  <div className="marketplace-item-details flex min-w-0 items-start gap-3 rounded-md bg-card p-6 text-card-foreground shadow-sm [.light_&]:shadow-none">
                    <Hash className="size-5 shrink-0 text-brand" aria-hidden="true" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <Heading level={2} size="sm" className="text-sm leading-5 font-semibold">
                        {ui('sellerSKeywords')}
                      </Heading>
                      <div className="flex flex-wrap gap-1" data-cy="marketplace-seller-keywords">
                        {record.tags.map((tag) => (
                          <Badge key={tag} variant="outline" className="text-muted-foreground">
                            #{tag}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                <MarketplaceCommunityTags
                  variant="info-card"
                  target={{ kind: TagKind.LISTING, sellerPubky: record.ownerPubky, listingId: record.listingId }}
                />
                <MarketplaceReviewsSection reviews={reviews} listingId={record.listingId} infoCard />
              </div>
            </section>
          </div>
          <div className="min-w-0 lg:col-start-1 lg:row-start-2">
            <MarketplaceSimilarItems categoryId={record.categoryId} sellerPubky={sellerPubky} listingId={listingId} />
          </div>
        </div>
      </Container>
    </MarketplaceContentLayout>
  );
}

function formatZoneShipping(
  state: Exclude<ListingShippingPreviewState, { status: 'none' }>,
  asset: { currency: string; exponent: number },
  locale: string,
  t: ShippingText,
): string {
  if (state.status === 'loading') return t('previewLoading');
  if (state.status === 'unreadable') return t('previewUnreadable');
  if (state.status === 'asset-mismatch') return t('previewCurrency');
  const { destination, countries } = state.preview;
  if (destination) {
    const country = countryDisplayName(destination.country, locale);
    if (destination.quotes === null) {
      return countries?.length
        ? t('otherCountries', { country, countries: formatShipsToCountries(countries, locale) })
        : t('unavailable', { country });
    }
    const rates = destination.quotes
      .map((quote) => {
        const price =
          quote.amountMinor === 0
            ? t('free')
            : formatCommerceMoney({ ...asset, amountMinor: quote.amountMinor }, locale);
        return `${quote.label} ${price}, ${formatShippingEstimate(quote, t)}`;
      })
      .join(' · ');
    return t('oneItem', { country, rates });
  }
  if (countries === null) return t('depends');
  return countries.length ? t('shipsTo', { countries: formatShipsToCountries(countries, locale) }) : t('noCountry');
}

function listingShippingInfo(
  record: CommerceListingRecord,
  methods: readonly MarketplaceFulfillmentMethod[],
  zoneShipping: ListingShippingPreviewState,
  asset: { currency: string; exponent: number },
  locale: string,
  t: ShippingText,
): { text: string; badge: boolean } {
  if (!methods.includes('shipping'))
    return { text: t(methods.includes('pickup') ? 'pickupOnly' : 'digital'), badge: false };
  if (zoneShipping.status !== 'none') return { text: formatZoneShipping(zoneShipping, asset, locale, t), badge: false };

  const flat = record.shippingOptions.find((option) => option.pricing === 'flat');
  if (flat) {
    const text =
      flat.price.amountMinor === 0 ? t('freeBadge') : t('flatRate', { rate: formatCommerceMoney(flat.price, locale) });
    return { text, badge: true };
  }
  if (record.shippingOptions.some((option) => option.pricing === 'free')) return { text: t('freeBadge'), badge: true };
  return { text: t('checkoutRate'), badge: false };
}
