'use client';

import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowLeft, LayoutDashboard, Store, User, UserCheck, UserPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { APP_ROUTES, getProfileRoute, MARKETPLACE_ROUTES, PROFILE_ROUTES } from '@/app/routes';
import { TagKind } from '@/application/tag/tag.types';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { Typography } from '@/atoms/Typography/Typography';
import { getCommerceAdapterMode } from '@/config/commerce';
import { getSocialHostUrl } from '@/config/social';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useCommerceShopFollow } from '@/hooks/useCommerceShopFollow/useCommerceShopFollow';
import { useIsEmbedded } from '@/hooks/useIsEmbedded/useIsEmbedded';
import { useLiveSellerShop } from '@/hooks/useLiveSellerShop/useLiveSellerShop';
import {
  buildMarketplaceCatalogItems,
  isCatalogItemOpen,
  type MarketplaceCatalogItem,
} from '@/hooks/useMarketplaceCatalog/useMarketplaceCatalog.utils';
import { useMarketplaceMediaUrl } from '@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl';
import { useMarketplaceReviews } from '@/hooks/useMarketplaceReviews/useMarketplaceReviews';
import { useSellerPaymentBadges } from '@/hooks/useSellerPaymentBadges/useSellerPaymentBadges';
import { useSellingAvailability } from '@/hooks/useSellingAvailability/useSellingAvailability';
import { sellerDeclaration } from '@/libs/commerce/eu-region';
import { resolveSellerDeliveryTerms, sellerDeliveryTermsCopy } from '@/libs/commerce/seller-delivery-terms';
import { formatShipsToCountries, shopShipsToCountries } from '@/libs/commerce/ships-to';
import { MarketplacePaymentMethodBadges } from '@/molecules/MarketplacePaymentMethodBadges/MarketplacePaymentMethodBadges';
import { ChatEntryButton } from '@/organisms/Chat/ChatEntryButton';
import { MarketplaceCommunityTags } from '@/organisms/Marketplace/MarketplaceCommunityTags';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceListingCard } from '@/organisms/Marketplace/MarketplaceListingCard';
import { MarketplaceReputationHeader } from '@/organisms/Marketplace/MarketplaceReputationHeader';
import { MarketplaceReviewsSection } from '@/organisms/Marketplace/MarketplaceReviewsSection';
import { ShopProfileCard } from '@/organisms/Marketplace/ShopProfileCard/ShopProfileCard';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';
import { useAuthStore } from '@/stores/auth/auth.store';
import { MarketplaceSkeleton } from './Marketplace.skeleton';

export function MarketplaceShop({ sellerPubky }: { sellerPubky: string }) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceShop');
  const follow = useCommerceShopFollow(sellerPubky);
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const isOwner = currentUserPubky === sellerPubky;
  const paymentBadges = useSellerPaymentBadges(sellerPubky);
  // One list for the review section and the rating header, so a reviewer chip changes both.
  const reviews = useMarketplaceReviews({ sellerPubky });
  const profileRoute = getProfileRoute(PROFILE_ROUTES.PROFILE, sellerPubky);
  const socialProfileUrl = getSocialHostUrl(profileRoute);
  // A store has no profile pages and is its own home: the seller is reached through Messages, and
  // there is no catalogue to go back to.
  const storeMode = useStoreState().kind !== 'off';
  // Embedded in the host app, the profile link must replace the whole page, not just this frame.
  const isEmbedded = useIsEmbedded();
  // The shop record lives on the seller's homeserver; a visitor's local cache
  // may not hold it yet, so resolve network-first and only then treat a
  // missing record as "this seller has no shop". The hook also keeps it
  // current while the page is open.
  const shopFetchSettled = useLiveSellerShop(sellerPubky, {
    live: getCommerceAdapterMode() !== 'sandbox' || storeMode,
  });
  const [hasMoreListings, setHasMoreListings] = useState(false);
  const [nextSkip, setNextSkip] = useState(0);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const sellerEpochRef = useRef(0);
  const loadingMoreRef = useRef(false);

  useEffect(() => {
    sellerEpochRef.current += 1;
    loadingMoreRef.current = false;
    setHasMoreListings(false);
    setNextSkip(0);
    setIsLoadingMore(false);
    let active = true;
    // Best-effort: hydrate this seller's listings from the Nexus index (in a
    // store, the seller's homeserver) so a direct shop visit is not limited to
    // what this device already cached.
    void CommerceController.fetchSellerCatalogListingsPage(sellerPubky)
      .then((page) => {
        if (!active) return;
        setHasMoreListings(page.hasMore);
        setNextSkip(page.nextSkip);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [sellerPubky]);

  const loadMoreListings = async () => {
    if (!hasMoreListings || loadingMoreRef.current) return;
    const epoch = sellerEpochRef.current;
    loadingMoreRef.current = true;
    setIsLoadingMore(true);
    try {
      const page = await CommerceController.fetchSellerCatalogListingsPage(
        sellerPubky,
        nextSkip > 0 ? { skip: nextSkip } : undefined,
      );
      if (sellerEpochRef.current !== epoch) return;
      const progressed = page.nextSkip > nextSkip && page.fetchedCount > 0;
      setHasMoreListings(progressed && page.hasMore);
      if (progressed) setNextSkip(page.nextSkip);
    } catch {
      // Retain already-loaded listings if the index is temporarily unreachable.
    } finally {
      if (sellerEpochRef.current === epoch) {
        loadingMoreRef.current = false;
        setIsLoadingMore(false);
      }
    }
  };

  const shop = useLiveQuery(() => CommerceController.getShop(sellerPubky), [sellerPubky]);
  // Same two catalog sources as the home grid: hydrated canonical records
  // plus Nexus index projections discovered for this seller.
  const sellerListings = useLiveQuery(() => CommerceController.getListingsBySeller(sellerPubky), [sellerPubky]);
  const sellerEntries = useLiveQuery(() => CommerceController.getCatalogEntriesBySeller(sellerPubky), [sellerPubky]);
  // The local cache also holds records in other states (a review's listing is
  // read for its summary even when paused), so the storefront keeps only what
  // a buyer can act on, like the home grid.
  const listings =
    sellerListings === undefined || sellerEntries === undefined
      ? undefined
      : buildMarketplaceCatalogItems(sellerListings, sellerEntries).filter((item) => isCatalogItemOpen(item));

  const isLoading = listings === undefined || shop === undefined || (!shop && !shopFetchSettled);

  // A media URI that resolves but whose bytes 404 (e.g. a seller on another
  // homeserver) must not leave a broken image; fall back like the cards do.
  const bannerUrl = useMarketplaceMediaUrl(shop?.record.bannerUrl);
  const avatarUrl = useMarketplaceMediaUrl(shop?.record.avatarUrl);
  const shipsToCountries = shopShipsToCountries(shop?.record);

  return (
    <MarketplaceContentLayout className="pb-28 lg:pb-16">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        {!storeMode && (
          <Link
            href={APP_ROUTES.MARKETPLACE}
            overrideDefaults
            className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4" />
            {ui('market')}
          </Link>
        )}

        {isLoading ? (
          <MarketplaceSkeleton count={4} />
        ) : shop ? (
          <>
            <ShopProfileCard
              variant="full"
              name={shop.record.name}
              bio={shop.record.bio}
              avatarUrl={avatarUrl}
              bannerUrl={bannerUrl}
              location={shop.record.location}
              vacation={shop.record.vacationMode}
              sellerStatus={sellerDeclaration(shop.record)}
              bannerAlt={`${shop.record.name} banner`}
              avatarAlt={`${shop.record.name} avatar`}
              locationExtras={
                <MarketplaceCommunityTags target={{ kind: TagKind.SHOP, ownerPubky: sellerPubky }} variant="inline" />
              }
              afterLocation={
                <>
                  <MarketplaceReputationHeader
                    sellerPubky={sellerPubky}
                    variant="full"
                    filterSummary={reviews.filterSummary}
                    className="mt-3"
                  />
                  <MarketplacePaymentMethodBadges
                    methods={paymentBadges}
                    className="mt-3"
                    testId="marketplace-shop-payment-methods"
                  />
                </>
              }
              aside={
                <div className="flex flex-col items-start gap-4 sm:items-end">
                  <div className="flex flex-wrap gap-2">
                    {isOwner ? (
                      <StorefrontOwnerActions />
                    ) : (
                      <Button
                        variant={follow.isFollowing ? 'default' : 'secondary'}
                        className="rounded-full"
                        aria-pressed={follow.isFollowing}
                        disabled={follow.isMutating}
                        onClick={follow.toggle}
                      >
                        {follow.isFollowing ? <UserCheck className="size-4" /> : <UserPlus className="size-4" />}
                        {follow.isFollowing ? ui('following') : ui('followShop')}
                      </Button>
                    )}
                    {storeMode ? (
                      <ChatEntryButton
                        peerPubky={sellerPubky}
                        label={productText('messageSeller')}
                        size="default"
                        className="rounded-full"
                        dataTestId="store-message-seller"
                      />
                    ) : (
                      <Button asChild variant="secondary" className="rounded-full">
                        <a
                          href={socialProfileUrl}
                          target={isEmbedded ? '_top' : undefined}
                          data-cy="profile-on-pubky-link"
                        >
                          <User className="size-4" />
                          {isOwner ? ui('myProfileOnPubky') : ui('profileOnPubky')}
                        </a>
                      </Button>
                    )}
                  </div>
                  <div className="flex gap-6 text-sm">
                    <div>
                      <Typography as="p" className="text-2xl font-bold">
                        {hasMoreListings ? `${listings.length}+` : listings.length}
                      </Typography>
                      <Typography as="p" className="text-muted-foreground">
                        {ui('listings')}
                      </Typography>
                    </div>
                    <div>
                      <Typography as="p" className="text-2xl font-bold">
                        {ui('yes')}
                      </Typography>
                      <Typography as="p" className="text-muted-foreground">
                        {ui('ownerSigned')}
                      </Typography>
                    </div>
                  </div>
                </div>
              }
            />

            {shipsToCountries && (
              <Typography as="p" className="text-sm text-muted-foreground" data-testid="marketplace-shop-ships-to">
                {ui('shipsTo')} {formatShipsToCountries(shipsToCountries)}
              </Typography>
            )}
            <Typography as="p" className="text-sm text-muted-foreground" data-testid="marketplace-shop-delivery-terms">
              {sellerDeliveryTermsCopy(resolveSellerDeliveryTerms(shop.record))}
            </Typography>

            <ShopListingsGrid
              listings={listings}
              shopName={shop.record.name}
              isOwner={isOwner}
              hasMore={hasMoreListings}
              isLoadingMore={isLoadingMore}
              onLoadMore={() => void loadMoreListings()}
            />

            {/* The section styles its own container and renders NOTHING when no
                review index serves this deployment — no empty card shell. */}
            <MarketplaceReviewsSection reviews={reviews} className="rounded-md bg-card p-5" />
          </>
        ) : (
          <>
            <Card className="overflow-hidden rounded-md p-0">
              <div className="h-28 bg-linear-to-br from-brand/24 to-brand/8 sm:h-40" />
              <CardContent className="flex flex-col gap-4 p-6 sm:flex-row sm:items-end sm:justify-between">
                <div className="-mt-16">
                  <div className="mb-4 flex size-20 items-center justify-center rounded-2xl border-4 border-card bg-brand text-brand-foreground shadow-lg [.light_&]:shadow-none">
                    <Store className="size-9" aria-hidden="true" />
                  </div>
                  <Heading level={1} size="xl" className="text-3xl break-all sm:text-5xl">
                    {sellerPubky.slice(0, 10)}…
                  </Heading>
                  <Typography as="p" className="mt-2 max-w-2xl text-muted-foreground">
                    {isOwner ? ui('addAShopNameDescriptionAndImagesTo') : ui('thisSellerHasnTSetUpAShop')}
                  </Typography>
                  <MarketplaceReputationHeader
                    sellerPubky={sellerPubky}
                    variant="full"
                    filterSummary={reviews.filterSummary}
                    className="mt-3"
                  />
                  <MarketplacePaymentMethodBadges
                    methods={paymentBadges}
                    className="mt-3"
                    testId="marketplace-shop-payment-methods"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  {isOwner ? (
                    <StorefrontOwnerActions />
                  ) : storeMode ? (
                    <ChatEntryButton
                      peerPubky={sellerPubky}
                      label={productText('messageSeller')}
                      size="default"
                      className="rounded-full"
                      dataTestId="store-message-seller"
                    />
                  ) : (
                    <Button asChild variant="secondary" className="rounded-full">
                      <a
                        href={socialProfileUrl}
                        target={isEmbedded ? '_top' : undefined}
                        data-cy="profile-on-pubky-link"
                      >
                        <User className="size-4" />
                        {ui('profileOnPubky')}
                      </a>
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>

            <ShopListingsGrid
              listings={listings}
              isOwner={isOwner}
              hasMore={hasMoreListings}
              isLoadingMore={isLoadingMore}
              onLoadMore={() => void loadMoreListings()}
            />

            <MarketplaceReviewsSection reviews={reviews} className="rounded-md bg-card p-5" />
          </>
        )}
      </Container>
    </MarketplaceContentLayout>
  );
}

function ShopListingsGrid({
  listings,
  shopName,
  isOwner,
  hasMore,
  isLoadingMore,
  onLoadMore,
}: {
  listings: MarketplaceCatalogItem[];
  shopName?: string;
  isOwner: boolean;
  hasMore: boolean;
  isLoadingMore: boolean;
  onLoadMore: () => void;
}) {
  const ui = useTranslations('MarketplaceShop');
  const storeState = useStoreState();
  const selling = useSellingAvailability();
  // An owner who can't sell from here is not pointed at Sell: it only leads to the block page.
  const canPublish = isOwner && !selling.held;
  // A store has no wider market to browse.
  const showBrowseMarket = !canPublish && storeState.kind === 'off';
  if (listings.length === 0) {
    if (hasMore) {
      return (
        <div className="flex min-h-64 flex-col items-center justify-center rounded-md bg-card/40 p-6 text-center">
          <Store className="mb-4 size-10 text-muted-foreground" />
          <Heading level={2} size="md">
            {ui('noOpenListingsOnThisPage')}
          </Heading>
          <Typography as="p" className="mt-2 text-muted-foreground">
            {ui('moreListingsFromThisSellerMayBeAvailable')}
          </Typography>
          <Button
            variant="secondary"
            className="mt-6 rounded-full"
            data-testid="shop-load-more"
            disabled={isLoadingMore}
            onClick={onLoadMore}
          >
            {isLoadingMore ? ui('loadingMore') : ui('loadMoreListings')}
          </Button>
        </div>
      );
    }
    return (
      <div className="flex min-h-64 flex-col items-center justify-center rounded-md bg-card/40 p-6 text-center">
        <Store className="mb-4 size-10 text-muted-foreground" />
        <Heading level={2} size="md">
          {isOwner ? ui('noListingsYet') : ui('noListingsFromThisSellerYet')}
        </Heading>
        <Typography as="p" className="mt-2 text-muted-foreground">
          {canPublish
            ? ui('publishYourFirstItemToFillThisPage')
            : isOwner && selling.sellingMessage
              ? selling.sellingMessage
              : showBrowseMarket
                ? ui('checkBackLaterOrBrowseTheMarketplace')
                : ui('checkBackLater')}
        </Typography>
        {(canPublish || showBrowseMarket) && (
          <Button asChild className="mt-6 rounded-full">
            <Link href={canPublish ? MARKETPLACE_ROUTES.SELL : APP_ROUTES.MARKETPLACE} overrideDefaults>
              {canPublish ? ui('sellAnItem') : ui('browseTheMarket')}
            </Link>
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 lg:gap-5">
        {listings.map((listing) => (
          <MarketplaceListingCard key={listing.id} listing={listing} shopName={shopName} />
        ))}
      </div>
      {hasMore && (
        <div className="flex justify-center">
          <Button
            variant="secondary"
            className="rounded-full"
            data-testid="shop-load-more"
            disabled={isLoadingMore}
            onClick={onLoadMore}
          >
            {isLoadingMore ? ui('loadingMore') : ui('loadMoreListings')}
          </Button>
        </div>
      )}
    </div>
  );
}

function StorefrontOwnerActions() {
  const ui = useTranslations('MarketplaceShop');
  return (
    <>
      <Button asChild variant="secondary" className="rounded-full">
        <Link href={MARKETPLACE_ROUTES.MY_SHOP} overrideDefaults>
          <Store className="size-4" aria-hidden="true" />
          {ui('editStorefront')}
        </Link>
      </Button>
      <Button asChild variant="secondary" className="rounded-full">
        <Link href={MARKETPLACE_ROUTES.DASHBOARD} overrideDefaults>
          <LayoutDashboard className="size-4" aria-hidden="true" />
          {ui('manageShop')}
        </Link>
      </Button>
    </>
  );
}
