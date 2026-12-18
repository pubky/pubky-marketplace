'use client';

import { useLayoutEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Gavel, ShieldCheck, Store, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { BasePathImage as Image } from '@/atoms/BasePathImage/BasePathImage';
import { Button } from '@/atoms/Button/Button';
import { Card } from '@/atoms/Card/Card';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Input } from '@/atoms/Input/Input';
import { Typography } from '@/atoms/Typography/Typography';
import { isDurableCommerceMode } from '@/config/commerce';
import { buildFeatureDiscoveryDeviceStorageKey, MARKETPLACE_PROMO_STORAGE_ID } from '@/config/featureDiscovery';
import { SEARCH_CLOSED_STYLE } from '@/config/search';
import { useMarketplaceCatalog } from '@/hooks/useMarketplaceCatalog/useMarketplaceCatalog';
import {
  DROP_DISPLAY_BUCKET_ORDER,
  type MarketplaceCatalogItem,
  orderNewestFirst,
} from '@/hooks/useMarketplaceCatalog/useMarketplaceCatalog.utils';
import { useMarketplaceCategoryParam } from '@/hooks/useMarketplaceCategoryParam/useMarketplaceCategoryParam';
import { useMarketplaceDrops } from '@/hooks/useMarketplaceDrops/useMarketplaceDrops';
import { useMarketplacePaymentFilterOptions } from '@/hooks/useMarketplacePaymentFilterOptions/useMarketplacePaymentFilterOptions';
import { useMarketplacePromoDismissal } from '@/hooks/useMarketplacePromoDismissal/useMarketplacePromoDismissal';
import { useMarketplaceSellingAccess } from '@/hooks/useMarketplaceSellingAccess/useMarketplaceSellingAccess';
import { useMarketplaceWatchDetection } from '@/hooks/useMarketplaceWatchDetection/useMarketplaceWatchDetection';
import { useRequireAuth } from '@/hooks/useRequireAuth/useRequireAuth';
import { useSellingAvailability } from '@/hooks/useSellingAvailability/useSellingAvailability';
import type { CommerceShopRecord } from '@/libs/commerce/marketplace-records';
import { paymentFilterUnavailableCopy } from '@/libs/commerce/payment-method-filter';
import { removeMarketplacePromoPrepaintStyle } from '@/libs/commerce/promo-prepaint';
import { cn } from '@/libs/utils/utils';
import { DropCard } from '@/organisms/Marketplace/DropCard';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceFilters } from '@/organisms/Marketplace/MarketplaceFilters';
import { MarketplaceListingCard } from '@/organisms/Marketplace/MarketplaceListingCard';
import { MarketplaceSavedSearches } from '@/organisms/Marketplace/MarketplaceSavedSearches';
import { MarketplaceSectionNav } from '@/organisms/Marketplace/MarketplaceSectionNav';
import { MarketplaceSessionConnectDialog } from '@/organisms/Marketplace/MarketplaceSessionConnectDialog';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { MarketplaceSkeleton } from './Marketplace.skeleton';

const MARKETPLACE_PROMO_DEVICE_STORAGE_KEY = buildFeatureDiscoveryDeviceStorageKey(MARKETPLACE_PROMO_STORAGE_ID);

export function Marketplace({
  initialListings = [],
  initialShops = [],
}: {
  initialListings?: MarketplaceCatalogItem[];
  initialShops?: CommerceShopRecord[];
}) {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('Marketplace');
  const filters = useTranslations('MarketplaceFilters');
  const router = useRouter();
  const { requireAuth } = useRequireAuth();
  const sellingAccess = useMarketplaceSellingAccess();
  const selling = useSellingAvailability();
  const [showSellingApproval, setShowSellingApproval] = useState(false);
  const query = useCommerceStore((state) => state.query);
  const setQuery = useCommerceStore((state) => state.setQuery);
  const saleFormat = useCommerceStore((state) => state.saleFormat);
  const categoryId = useCommerceStore((state) => state.categoryId);
  useMarketplaceCategoryParam();
  const countryCode = useCommerceStore((state) => state.countryCode);
  const drops = useMarketplaceDrops();
  // The drop index has no category or location fields: exclude unknown matches.
  const visibleDrops =
    (saleFormat === 'all' || saleFormat === 'drops') && !categoryId && !countryCode
      ? DROP_DISPLAY_BUCKET_ORDER.flatMap((bucket) =>
          drops.buckets[bucket]
            .filter((entry) =>
              `${entry.title} ${entry.description} ${entry.owner_id}`
                .toLowerCase()
                .includes(query.trim().toLowerCase()),
            )
            .map((entry) => ({ entry, bucket })),
        )
      : [];
  const sort = useCommerceStore((state) => state.sort);
  const layout = useCommerceStore((state) => state.layout);
  const catalog = useMarketplaceCatalog(initialListings, initialShops);
  const { shopsBySeller, adapterMode, listings, facetPool, countryFacetPool } = catalog;
  const listingCards = listings.map((listing) => ({ kind: 'listing' as const, listing }));
  const { paymentFilter } = catalog;
  const paymentFilterOptions = useMarketplacePaymentFilterOptions();
  // Drops follow the payment filter too: their seller must be in the set.
  const dropCards = uniqueDropCards(
    visibleDrops
      .filter(({ entry }) => paymentFilter.status === 'off' || paymentFilter.sellers?.has(entry.owner_id) === true)
      .map((drop) => ({ kind: 'drop' as const, ...drop })),
  );
  const catalogListingCards = saleFormat === 'drops' ? [] : listingCards;
  const catalogCards: Array<(typeof listingCards)[number] | (typeof dropCards)[number]> = [];
  if (sort === 'newest' && saleFormat === 'all') {
    catalogCards.push(
      ...orderNewestFirst(
        listingCards.map((card) => ({ card, at: card.listing.updatedAt })),
        dropCards.map((card) => ({
          card,
          at: Date.parse(card.entry.starts_at) || 0,
          upcoming: card.bucket === 'upcoming',
        })),
      ),
    );
  } else {
    catalogCards.push(...dropCards, ...catalogListingCards);
  }
  const resultCount = catalogListingCards.length + dropCards.length;
  const isLoading =
    (saleFormat !== 'drops' && catalog.isLoading && listings.length === 0) ||
    ((saleFormat === 'all' || saleFormat === 'drops') && drops.isLoading && resultCount === 0);
  const { showPromo, isResolved: isPromoDismissalResolved, dismissPromo } = useMarketplacePromoDismissal();
  const [promoStorageHydrated, setPromoStorageHydrated] = useState(false);
  const [isPromoDismissedOnDevice, setIsPromoDismissedOnDevice] = useState(false);
  const [isPromoDismissing, setIsPromoDismissing] = useState(false);
  // Visiting the marketplace (or refocusing its tab) runs the bounded
  // watchlist detection pass — the app has no background daemon.
  useMarketplaceWatchDetection();
  const shouldShowPromo = showPromo && promoStorageHydrated && !isPromoDismissedOnDevice;
  // Until both dismissal reads resolve, keep the server-rendered promo mounted:
  // mounting it later would push the catalog down after the first paint.
  const isPromoResolved = promoStorageHydrated && isPromoDismissalResolved;
  const renderPromo = shouldShowPromo || !isPromoResolved;

  useLayoutEffect(() => {
    try {
      setIsPromoDismissedOnDevice(window.localStorage.getItem(MARKETPLACE_PROMO_DEVICE_STORAGE_KEY) === 'dismissed');
    } catch {
      setIsPromoDismissedOnDevice(false);
    } finally {
      setPromoStorageHydrated(true);
    }
  }, []);

  useLayoutEffect(() => {
    if (isPromoResolved) removeMarketplacePromoPrepaintStyle();
  }, [isPromoResolved]);

  const dismissMarketplacePromo = () => {
    setIsPromoDismissing(true);
    window.setTimeout(() => {
      dismissPromo();
      setIsPromoDismissedOnDevice(true);
      try {
        window.localStorage.setItem(MARKETPLACE_PROMO_DEVICE_STORAGE_KEY, 'dismissed');
      } catch {
        // The in-memory state still hides the promo for this tab.
      }
    }, 180);
  };

  return (
    <MarketplaceContentLayout
      hasGradientBackground={false}
      className="marketplace-surface pb-28 lg:pb-16"
      classNameWrapperContent="overflow-visible lg:overflow-visible"
    >
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <MarketplaceSectionNav
          className="mb-0 after:h-16"
          onNavigate={(href) => requireAuth(() => router.push(href))}
        />
        {renderPromo && (
          <section
            data-marketplace-promo=""
            aria-label={ui('marketPromo')}
            className={cn(
              'marketplace-promo-enter relative overflow-hidden rounded-md bg-card p-6 sm:p-10',
              isPromoDismissing && 'marketplace-promo-exit',
            )}
          >
            <Button
              variant="ghost"
              size="icon"
              aria-label={ui('dismissMarketPromo')}
              onClick={dismissMarketplacePromo}
              className="absolute top-2 right-2 z-10 size-8 text-muted-foreground hover:text-foreground sm:top-3 sm:right-3 sm:size-10"
            >
              <X className="size-4" />
            </Button>
            <div className="flex flex-col items-start gap-6 sm:flex-row sm:items-center">
              <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                <Heading
                  level={2}
                  size="xl"
                  className="relative pr-8 text-3xl leading-tight sm:text-4xl lg:pr-0 lg:text-5xl"
                >
                  <span className="text-foreground-strong">{ui('findSomethingRare')}</span>{' '}
                  <span className="text-brand">{ui('tradeFreely')}</span>
                </Heading>
                <div className="relative mt-6 hidden w-full gap-6 sm:grid sm:grid-cols-3">
                  {[
                    { icon: Gavel, label: ui('fairAuctions'), detail: ui('verifiedBidSummary') },
                    { icon: ShieldCheck, label: ui('signedByOwner'), detail: ui('signedListingSummary') },
                    {
                      icon: ArrowRight,
                      label: ui('localFirst'),
                      detail: ui('localCatalogSummary'),
                    },
                  ].map(({ icon: Icon, label, detail }) => (
                    <Card key={label} className="flex-row items-start gap-4 rounded-md bg-background p-6">
                      <div className="rounded-full bg-brand/15 p-2 text-brand">
                        <Icon className="size-5" />
                      </div>
                      <div>
                        <Typography as="h3" className="font-semibold">
                          {label}
                        </Typography>
                        <Typography as="p" className="mt-1 text-sm text-muted-foreground">
                          {detail}
                        </Typography>
                      </div>
                    </Card>
                  ))}
                </div>
              </div>
              <Image
                src="/images/marketplace/marketplace-icon.png"
                alt=""
                preload
                width={1280}
                height={1280}
                sizes="(min-width: 1024px) 152px, (min-width: 640px) 112px, 144px"
                className="h-auto w-36 shrink-0 self-center sm:w-28 sm:self-auto lg:w-38"
              />
            </div>
          </section>
        )}

        <section id="marketplace-catalog" className="flex scroll-mt-28 flex-col gap-6">
          <MarketplaceFilters
            resultCount={resultCount}
            facetPool={facetPool}
            countryFacetPool={countryFacetPool}
            paymentMethodOptions={paymentFilterOptions}
            searchControl={
              <div
                className="relative flex h-8 min-w-48 flex-1 items-center gap-1.5 rounded-full border border-border pl-3"
                style={SEARCH_CLOSED_STYLE}
              >
                <Input
                  aria-label={ui('filterMarket')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={ui('search')}
                  className="h-auto min-w-0 flex-1 border-none bg-transparent p-0 text-xs font-medium text-foreground md:text-xs"
                />
                <span
                  className="shrink-0 text-xs font-medium whitespace-nowrap text-muted-foreground"
                  aria-live="polite"
                >
                  {filters('itemCount', { count: resultCount })}
                </span>
                <MarketplaceSavedSearches />
              </div>
            }
            sellControl={
              selling.held ? undefined : (
                <Button
                  size="sm"
                  className="ml-auto rounded-full text-xs font-bold"
                  onClick={() =>
                    requireAuth(() => {
                      if (sellingAccess.checkAccess()) router.push(MARKETPLACE_ROUTES.SELL);
                      else setShowSellingApproval(true);
                    })
                  }
                >
                  <Store className="size-4" />
                  {ui('sellAnItem')}
                </Button>
              )
            }
          />

          {adapterMode === 'unavailable' && (
            <div
              role="status"
              className="rounded-md border border-amber-500/30 bg-amber-500/10 p-4 text-notice-foreground"
            >
              {ui('marketTransactionsAreUnavailableInThisDeploymentPublic')}
            </div>
          )}

          {saleFormat === 'drops' && !drops.isLoading && (
            <Typography as="p" role="note" className="text-sm text-muted-foreground">
              {productText('discoverTimedLimitedReleasesOpenADropToCheck')}
            </Typography>
          )}
          {saleFormat === 'drops' &&
            !drops.isLoading &&
            ((!isDurableCommerceMode(adapterMode) && adapterMode !== 'sandbox') || drops.error || !drops.isIndexed) && (
              <Typography as="p" role="status" className="text-sm text-muted-foreground">
                {!isDurableCommerceMode(adapterMode)
                  ? ui('dropsAreNotAvailableInThisSandbox')
                  : (drops.error ?? ui('dropDiscoveryIsNotAvailableOnThisDeployment'))}
              </Typography>
            )}
          {isLoading ? (
            <MarketplaceSkeleton />
          ) : resultCount > 0 ? (
            <div
              className={cn(
                layout === 'grid'
                  ? 'grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-6 lg:grid-cols-4'
                  : 'grid grid-cols-1 gap-3 sm:gap-6',
              )}
            >
              {catalogCards.map((card, index) =>
                card.kind === 'drop' ? (
                  <DropCard
                    key={`drop:${card.entry.owner_id}:${card.entry.id}`}
                    entry={card.entry}
                    shopName={shopsBySeller.get(card.entry.owner_id)?.name}
                    bucket={card.bucket}
                    layout={layout}
                    index={index}
                  />
                ) : (
                  <MarketplaceListingCard
                    key={card.listing.id}
                    listing={card.listing}
                    shopName={shopsBySeller.get(card.listing.sellerId)?.name}
                    layout={layout}
                    index={index}
                  />
                ),
              )}
            </div>
          ) : (
            <div className="flex min-h-64 flex-col items-center justify-center rounded-md bg-card/40 p-6 text-center">
              <Store className="mb-4 size-10 text-muted-foreground" />
              {paymentFilter.status === 'unavailable' && paymentFilter.method ? (
                <>
                  <Heading level={2} size="md">
                    {ui('paymentFilterUnavailable')}
                  </Heading>
                  <Typography as="p" role="status" className="mt-2 text-muted-foreground">
                    {paymentFilterUnavailableCopy(paymentFilter.method)}
                  </Typography>
                </>
              ) : (
                <>
                  <Heading level={2} size="md">
                    {ui('noListingsMatch')}
                  </Heading>
                  <Typography as="p" className="mt-2 text-muted-foreground">
                    {ui('tryAnotherSearchOrClearTheActiveFilters')}
                  </Typography>
                </>
              )}
            </div>
          )}

          {catalog.hasMore && saleFormat !== 'drops' && !isLoading && (
            <div className="flex justify-center pt-2">
              <Button
                variant="secondary"
                className="rounded-full"
                data-testid="catalog-load-more"
                disabled={catalog.isLoadingMore}
                onClick={() => void catalog.loadMore()}
              >
                {catalog.isLoadingMore ? ui('loadingMore') : ui('loadMoreListings')}
              </Button>
            </div>
          )}
        </section>
      </Container>
      {showSellingApproval && (
        <MarketplaceSessionConnectDialog
          intent="sell"
          open={showSellingApproval}
          onOpenChange={setShowSellingApproval}
          hideTrigger
          onConnected={() => {
            setShowSellingApproval(false);
            router.push(MARKETPLACE_ROUTES.SELL);
          }}
        />
      )}
    </MarketplaceContentLayout>
  );
}

function uniqueDropCards<T extends { entry: { owner_id: string; id: string }; bucket: 'live' | 'upcoming' | 'ended' }>(
  cards: T[],
): T[] {
  const rank = { live: 0, upcoming: 1, ended: 2 } as const;
  const seen = new Set<string>();
  return [...cards]
    .sort((a, b) => rank[a.bucket] - rank[b.bucket])
    .filter((card) => {
      const key = `${card.entry.owner_id}:${card.entry.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
