'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  BadgeCheck,
  Banknote,
  Copy,
  Download,
  History,
  ImageIcon,
  Package,
  Pause,
  PencilLine,
  Play,
  Plug,
  Plus,
  ReceiptText,
  ShoppingBag,
  Store,
  Trash2,
  TrendingUp,
  Truck,
  Wallet,
} from 'lucide-react';
import { useLocale } from 'next-intl';
import { useTranslations } from 'next-intl';
import { getMarketplaceListingEditRoute, getMarketplaceListingRoute, MARKETPLACE_ROUTES } from '@/app/routes';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Checkbox } from '@/atoms/Checkbox/Checkbox';
import { Container } from '@/atoms/Container/Container';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { Heading } from '@/atoms/Heading/Heading';
import { Image } from '@/atoms/Image/Image';
import { Link } from '@/atoms/Link/Link';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { getCommerceAdapterMode, isDurableCommerceMode } from '@/config/commerce';
import { CommerceController } from '@/controllers/commerce/commerce';
import { useDeleteMarketplaceListings } from '@/hooks/useDeleteMarketplaceListings/useDeleteMarketplaceListings';
import { useDeliveryKeyCustodyNotice } from '@/hooks/useDeliveryKeyCustodyNotice/useDeliveryKeyCustodyNotice';
import { useIsMobile } from '@/hooks/useIsMobile/useIsMobile';
import { useListingTableQuery } from '@/hooks/useListingTableQuery/useListingTableQuery';
import { useMarketplaceFirstMediaUrl } from '@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl';
import { useMarketplaceSellerDashboard } from '@/hooks/useMarketplaceSellerDashboard/useMarketplaceSellerDashboard';
import { useNowMs } from '@/hooks/useNowMs/useNowMs';
import { useSellerPaymentMethodGate } from '@/hooks/useSellerPaymentMethodGate/useSellerPaymentMethodGate';
import { useSellingAvailability } from '@/hooks/useSellingAvailability/useSellingAvailability';
import { isLiveAuction } from '@/libs/commerce/auction-removal';
import { formatCommerceMoney } from '@/libs/commerce/format';
import { listingPublishNeedsMarketplaceSession } from '@/libs/commerce/listing-publish-guards';
import {
  filterListingRows,
  listingFacetCounts,
  paginateListingRows,
  sortListingRows,
} from '@/libs/commerce/listing-table';
import { commerceListingFulfillmentMethods } from '@/libs/commerce/marketplace-records';
import { DeliveryKeyCustodyNotice } from '@/molecules/Marketplace/DeliveryKeyCustodyNotice';
import { SellingUnavailableNotice } from '@/molecules/Marketplace/SellingUnavailableNotice';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { toast } from '@/molecules/Toaster/toast';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceFinishSetupPanel } from '@/organisms/Marketplace/MarketplaceFinishSetupPanel';
import { MarketplaceListingDeleteDialog } from '@/organisms/Marketplace/MarketplaceListingDeleteDialog';
import {
  ListingPagination,
  ListingSelectionBanner,
  MarketplaceListingFilterBar,
  SortableHeader,
} from '@/organisms/Marketplace/MarketplaceListingTableControls';
import { MarketplaceSectionNav } from '@/organisms/Marketplace/MarketplaceSectionNav';
import { MarketplaceSessionConnectDialog } from '@/organisms/Marketplace/MarketplaceSessionConnectDialog';
import { useStoreState } from '@/providers/StoreStateProvider/StoreStateProvider';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

export function MarketplaceDashboard() {
  const productText = useTranslations('ProductCopy');
  const displayLocale = useLocale();
  const labels = useTranslations('MarketplaceUiLabels');
  const ui = useTranslations('MarketplaceDashboard');
  const dashboard = useMarketplaceSellerDashboard();
  const deliveryKeyNotice = useDeliveryKeyCustodyNotice();
  const isMobile = useIsMobile({ breakpoint: 'md' });
  const router = useRouter();
  const selling = useSellingAvailability();
  // Blocked, or still reading the region: everything that publishes or sets up selling is off, the rest stays.
  const sellingHeld = selling.held;
  const table = useListingTableQuery();
  // Until the stores' mappings are read every listing looks hand-made, so a source in the URL is not applied yet.
  const filterQuery = dashboard.sourcesReady ? table.query : { ...table.query, source: null };
  const visibleRows = sortListingRows(
    filterListingRows(dashboard.tableRows, filterQuery),
    table.query.sort,
    table.query.dir,
  );
  const listingPage = paginateListingRows(visibleRows, table.query.page);
  const facetCounts = listingFacetCounts(dashboard.tableRows, filterQuery);
  // A selection belongs to the filters it was made under: changing a filter or the search starts a new one, so a
  // hidden row cannot come back selected when the filter is cleared. Sorting and paging keep it.
  const filterKey = JSON.stringify([
    table.query.q.trim(),
    table.query.state,
    table.query.format,
    table.query.checkout,
    filterQuery.source,
    table.query.stock,
  ]);
  const [selection, setSelection] = useState<{ key: string; ids: string[] }>({ key: filterKey, ids: [] });
  if (selection.key !== filterKey) setSelection({ key: filterKey, ids: [] });
  const selectedIds = selection.key === filterKey ? selection.ids : [];
  const setSelectedIds = (update: string[] | ((current: string[]) => string[])) =>
    setSelection((current) => {
      const base = current.key === filterKey ? current.ids : [];
      return { key: filterKey, ids: typeof update === 'function' ? update(base) : update };
    });
  const listingStates = [...new Set(dashboard.tableRows.map((row) => row.state))];
  const listingsById = new Map(dashboard.listings.map((listing) => [listing.id, listing]));
  // A selection never reaches rows the filters hide: bulk actions act on what the seller can see and counted.
  const visibleIds = new Set(visibleRows.map((row) => row.id));
  const selected = selectedIds.filter((id) => visibleIds.has(id));
  const selectedSet = new Set(selected);
  const pageIds = listingPage.rows.map((row) => row.id);
  const pageSelectedCount = pageIds.filter((id) => selectedSet.has(id)).length;
  const allMatchingSelected = visibleRows.length > 0 && selected.length === visibleRows.length;
  const selectedNeedingRegistration = selected.filter((id) => {
    const listing = listingsById.get(id);
    return listing !== undefined && dashboard.needsRegistration(listing);
  });
  const anyNeedsRegistration = dashboard.tableRows.some((row) => row.needsRegistration);
  const deleting = useDeleteMarketplaceListings({
    onDeleted: (deletedKeys) => setSelectedIds((current) => current.filter((id) => !deletedKeys.includes(id))),
  });
  const requestDelete = (listingIds: string[]) =>
    deleting.request(
      dashboard.listings
        .filter(({ id }) => listingIds.includes(id))
        .map(({ seller_id, listing_id, record }) => ({
          ownerPubky: seller_id,
          listingId: listing_id,
          title: record.title,
          record,
        })),
    );
  const [showSellingApproval, setShowSellingApproval] = useState(false);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [pendingDuplicateId, setPendingDuplicateId] = useState<string | null>(null);
  const [pendingUnsavedDraftId, setPendingUnsavedDraftId] = useState<string | null>(null);
  const [pendingStateChange, setPendingStateChange] = useState<{
    listingIds: string[];
    state: 'active' | 'paused';
  } | null>(null);
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const paymentGate = useSellerPaymentMethodGate();
  const nowMs = useNowMs(paymentGate.isDurable && !!marketplaceSession);
  const needsSellingApproval =
    paymentGate.isDurable &&
    (!marketplaceSession ||
      marketplaceSession.pubky !== currentUserPubky ||
      Date.parse(marketplaceSession.expiresAt) <= nowMs);
  // Normalize "no record" to null so `undefined` keeps meaning "still loading".
  const shop = useLiveQuery(
    () => (currentUserPubky ? CommerceController.getShop(currentUserPubky).then((found) => found ?? null) : null),
    [currentUserPubky],
  );
  const [shopFetchSettled, setShopFetchSettled] = useState(false);
  const soloShop = useStoreState().kind !== 'off';
  // No shop yet, or (in Marketplace mode) an untouched default storefront (both policies empty).
  const shopSetup =
    shop === null
      ? 'create'
      : !soloShop && shop && !shop.record.shippingPolicy?.trim() && !shop.record.returnPolicy?.trim()
        ? 'policies'
        : null;

  useEffect(() => {
    if (showSellingApproval && !needsSellingApproval) {
      setShowSellingApproval(false);
      router.push(MARKETPLACE_ROUTES.SELL);
    }
  }, [showSellingApproval, needsSellingApproval, router]);

  useEffect(() => {
    if (!currentUserPubky) return;
    let active = true;
    setShopFetchSettled(false);
    CommerceController.getOrFetchShop(currentUserPubky)
      .catch(() => undefined)
      .finally(() => {
        if (active) setShopFetchSettled(true);
      });
    return () => {
      active = false;
    };
  }, [currentUserPubky]);

  const runDuplicate = async (listingId: string, replaceUnsavedDraft = false, unsavedDraftId?: string) => {
    setDuplicatingId(listingId);
    const seeded = await dashboard.duplicateListing(
      listingId,
      unsavedDraftId ? { replaceUnsavedDraft, unsavedDraftId } : { replaceUnsavedDraft },
    );
    setDuplicatingId(null);
    if (seeded) router.push(MARKETPLACE_ROUTES.SELL);
  };

  const updateListingState = (requestedIds: string[], state: 'active' | 'paused') => {
    // A live auction stays live until it ends: its terms are what bidders acted on.
    const liveAuctionIds =
      state === 'paused'
        ? dashboard.listings
            .filter(({ id, record }) => requestedIds.includes(id) && isLiveAuction(record, Date.now()))
            .map(({ id }) => id)
        : [];
    const listingIds = requestedIds.filter((id) => !liveAuctionIds.includes(id));
    if (liveAuctionIds.length > 0) {
      toast({
        variant: 'warning',
        title: productText('auctionsStayLive'),
        description: productText('auctionsCannotBeUnlistedPublishedAuctionTermsStayLive'),
      });
    }
    if (listingIds.length === 0) return;
    const needsSession = dashboard.listings.some(
      (listing) =>
        listingIds.includes(listing.id) &&
        listingPublishNeedsMarketplaceSession(listing.record, { ...listing.record, state }),
    );
    if (needsSession && isDurableCommerceMode(getCommerceAdapterMode()) && !marketplaceSession) {
      setPendingStateChange({ listingIds, state });
      return;
    }
    void dashboard.updateListingState(listingIds, state);
  };

  const requestDuplicate = async (listingId: string) => {
    const unsavedDraftId = await dashboard.hasUnsavedListingDraft();
    if (unsavedDraftId) {
      setPendingDuplicateId(listingId);
      setPendingUnsavedDraftId(unsavedDraftId);
      return;
    }
    await runDuplicate(listingId);
  };

  const showDeliveryKeyCustody =
    soloShop &&
    deliveryKeyNotice.showNotice &&
    dashboard.listings.some(({ record }) =>
      commerceListingFulfillmentMethods(record.fulfillmentMethods).includes('shipping'),
    );

  const exportCsv = async () => {
    const csv = await dashboard.exportCsv();
    if (!csv) return;
    const url = URL.createObjectURL(new Blob([csv.slice()], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'pubky-marketplace-inventory.csv';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <MarketplaceContentLayout disableMainContentOverflow className="pb-28">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <MarketplaceSectionNav />
        <div>
          <Heading level={1} size="xl" className="text-4xl sm:text-6xl">
            {ui('myShop')}
          </Heading>
          <Typography as="p" className="mt-2 text-muted-foreground">
            {ui('manageYourListingsShopOrdersAndOffers')}
          </Typography>
        </div>
        <SellingUnavailableNotice selling={selling} testId="dashboard-selling-unavailable" />
        <nav aria-label={ui('shopActions')} className="flex flex-wrap items-center gap-2">
          <SellAnItemControl
            size="sm"
            needsApproval={needsSellingApproval}
            approvalVisible={showSellingApproval}
            onRequestApproval={() => setShowSellingApproval(true)}
            disabled={sellingHeld}
          />
          <Button asChild variant="secondary" size="sm" className="rounded-full text-xs font-bold">
            <Link href={MARKETPLACE_ROUTES.MY_SHOP} overrideDefaults>
              <Store className="size-4" />
              {ui('storefront')}
            </Link>
          </Button>
          {sellingHeld && (
            <Button asChild variant="secondary" size="sm" className="rounded-full text-xs font-bold">
              <Link href={MARKETPLACE_ROUTES.ORDERS} overrideDefaults>
                <ReceiptText className="size-4" aria-hidden="true" />
                {ui('orders')}
              </Link>
            </Button>
          )}
          <SellingNavLink held={sellingHeld} href={MARKETPLACE_ROUTES.INVENTORY}>
            <Package className="size-4" />
            {ui('inventory')}
          </SellingNavLink>
          <Button asChild variant="secondary" size="sm" className="rounded-full text-xs font-bold">
            <Link href={MARKETPLACE_ROUTES.SETTINGS_SHIPPING} overrideDefaults>
              <Truck className="size-4" aria-hidden="true" />
              {ui('shippingPresets')}
            </Link>
          </Button>
          <Button asChild variant="secondary" size="sm" className="rounded-full text-xs font-bold">
            <Link href={MARKETPLACE_ROUTES.SETTINGS} overrideDefaults>
              <Wallet className="size-4" aria-hidden="true" />
              {ui('shopSettings')}
            </Link>
          </Button>
          <SellingNavLink held={sellingHeld} href={MARKETPLACE_ROUTES.SETTINGS_STORE_CONNECTIONS}>
            <Plug className="size-4" aria-hidden="true" />
            {ui('storeConnections')}
          </SellingNavLink>
        </nav>
        <MarketplaceFinishSetupPanel
          catalogEmpty={!dashboard.isLoading && !dashboard.error && dashboard.listings.length === 0}
          sellingHeld={sellingHeld}
        />

        {dashboard.isLoading ? (
          <Skeleton className="h-48 w-full" />
        ) : (
          <>
            {/* A seller with published listings but no shop record dead-ends
                every buyer who taps "View shop", and the storefront the Shop
                publishes by default has no policies. Surface both here, where
                sellers actually work. */}
            {shopFetchSettled && shopSetup && dashboard.listings.length > 0 && (
              <Card className="rounded-md bg-card p-0">
                <CardContent className="flex flex-col gap-3 p-6 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <Typography as="h2" className="font-semibold">
                      {shopSetup === 'create' ? ui('yourStorefrontIsNotSetUp') : ui('addYourShippingAndReturnPolicies')}
                    </Typography>
                    <Typography as="p" className="text-sm text-muted-foreground">
                      {shopSetup === 'create'
                        ? ui('addAShopNameBioAndPolicies')
                        : ui('tellBuyersHowYouShipAndHandleReturns')}
                    </Typography>
                  </div>
                  <Button asChild className="shrink-0 rounded-full">
                    <Link href={MARKETPLACE_ROUTES.MY_SHOP} overrideDefaults>
                      <Store className="size-4" />
                      {shopSetup === 'create' ? ui('setUpYourStorefront') : ui('addPolicies')}
                    </Link>
                  </Button>
                </CardContent>
              </Card>
            )}
            {!soloShop &&
              shopFetchSettled &&
              shop &&
              !shopSetup &&
              !shop.record.sellerStatus &&
              dashboard.listings.length > 0 && (
                <Card className="rounded-md bg-card p-0" data-testid="seller-status-prompt">
                  <CardContent className="flex flex-col gap-3 p-6 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <Typography as="h2" className="font-semibold">
                        {ui('tellBuyersHowYouSell')}
                      </Typography>
                      <Typography as="p" className="text-sm text-muted-foreground">
                        {ui('sayWhetherYouSellAsAPrivateIndividual')}
                      </Typography>
                    </div>
                    <Button asChild className="shrink-0 rounded-full">
                      <Link href={MARKETPLACE_ROUTES.MY_SHOP} overrideDefaults>
                        <Store className="size-4" />
                        {ui('chooseHowYouSell')}
                      </Link>
                    </Button>
                  </CardContent>
                </Card>
              )}
            {showDeliveryKeyCustody && <DeliveryKeyCustodyNotice onDismiss={deliveryKeyNotice.dismissNotice} />}
            {dashboard.unfinishedDrafts.length > 1 && (
              <Card data-surface="listing-drafts-list" className="rounded-md bg-brand/5 p-0 shadow-lg">
                <CardContent className="grid gap-6 p-6">
                  <div className="flex items-start gap-3">
                    <History className="mt-1 size-5 shrink-0 text-brand" />
                    <div>
                      <Typography as="h2" className="font-semibold">
                        {ui('unfinishedDrafts')}
                      </Typography>
                      <Typography as="p" className="text-sm text-muted-foreground">
                        {ui('listingsSavedOnThisDeviceResumeOneOr')}
                      </Typography>
                    </div>
                  </div>
                  <SettingsSectionContent>
                    <ul className="flex flex-col gap-3">
                      {dashboard.unfinishedDrafts.map((draft) => (
                        <li
                          key={draft.listingId}
                          className="flex flex-col gap-2 rounded-md bg-background p-6 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div>
                            <Typography as="p" className="font-medium">
                              {draft.title}
                            </Typography>
                            <Typography as="p" className="text-sm text-muted-foreground">
                              {draft.ageLabel}
                            </Typography>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              className="rounded-full"
                              disabled={sellingHeld}
                              onClick={() => {
                                dashboard.resumeListingDraft(draft.listingId);
                                router.push(MARKETPLACE_ROUTES.SELL);
                              }}
                            >
                              {ui('resume')}
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              className="rounded-full"
                              onClick={() => {
                                void dashboard.discardListingDraft(draft.listingId);
                              }}
                            >
                              {ui('discard')}
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </SettingsSectionContent>
                </CardContent>
              </Card>
            )}
            {dashboard.actionNeeded.total > 0 && (
              <Card className="rounded-md bg-brand/5 p-0">
                <CardContent className="flex flex-col gap-4 p-6 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="mt-1 size-5 shrink-0 text-brand" />
                    <div>
                      <Typography as="h2" className="font-semibold">
                        {ui('actionNeeded')}
                      </Typography>
                      <Typography as="p" className="text-sm text-muted-foreground">
                        {[
                          dashboard.actionNeeded.ordersToShip > 0
                            ? `${dashboard.actionNeeded.ordersToShip} paid ${dashboard.actionNeeded.ordersToShip === 1 ? 'order' : 'orders'} to ship`
                            : null,
                          dashboard.actionNeeded.offersAwaitingReply > 0
                            ? `${dashboard.actionNeeded.offersAwaitingReply} open ${dashboard.actionNeeded.offersAwaitingReply === 1 ? 'offer' : 'offers'} awaiting your reply`
                            : null,
                          dashboard.actionNeeded.expiringAuctions > 0
                            ? `${dashboard.actionNeeded.expiringAuctions} expiring ${dashboard.actionNeeded.expiringAuctions === 1 ? 'auction' : 'auctions'}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </Typography>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {dashboard.actionNeeded.ordersToShip > 0 && (
                      <Button asChild variant="secondary" className="rounded-full">
                        <Link href={MARKETPLACE_ROUTES.ORDERS} overrideDefaults>
                          {ui('shipOrders')}
                        </Link>
                      </Button>
                    )}
                    {dashboard.actionNeeded.offersAwaitingReply > 0 && (
                      <Button asChild variant="secondary" className="rounded-full">
                        <Link href={MARKETPLACE_ROUTES.OFFERS} overrideDefaults>
                          {ui('reviewOffers')}
                        </Link>
                      </Button>
                    )}
                    {dashboard.actionNeeded.expiringAuctions > 0 && (
                      <Button asChild variant="secondary" className="rounded-full">
                        <Link href={MARKETPLACE_ROUTES.OFFERS} overrideDefaults>
                          {ui('checkAuctions')}
                        </Link>
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}
            {isMobile ? (
              <div
                className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-1"
                data-testid="marketplace-dashboard-kpi-chips"
                tabIndex={0}
                role="region"
                aria-label={ui('dashboardMetrics')}
              >
                {dashboardKpis(dashboard.metrics, displayLocale).map(({ label, value }) => (
                  <div key={label} className="shrink-0 rounded-md bg-card p-6">
                    <Typography as="p" className="text-sm font-semibold">
                      {value}
                    </Typography>
                    <Typography as="p" className="text-xs text-muted-foreground">
                      {labels(label)}
                    </Typography>
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-5">
                {dashboardKpis(dashboard.metrics, displayLocale).map(({ label, value, icon: Icon }) => (
                  <Card key={label} className="gap-3 rounded-md p-0">
                    <CardContent className="flex items-start justify-between gap-4 p-6">
                      <div className="min-w-0">
                        <Typography as="p" className="text-2xl font-bold">
                          {value}
                        </Typography>
                        <Typography as="p" className="text-sm text-muted-foreground">
                          {labels(label)}
                        </Typography>
                      </div>
                      <Icon className="size-6 shrink-0 text-brand" />
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}

            <Card className="rounded-md p-0 shadow-lg">
              {dashboard.error ? (
                <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-6">
                  <Heading level={3} size="md">
                    {ui('listingsCouldNotBeLoaded')}
                  </Heading>
                  <Typography as="p" className="mt-2 text-muted-foreground">
                    {dashboard.error}
                  </Typography>
                </div>
              ) : (
                <CardContent className="grid gap-6 p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <Typography as="h2" className="text-xl font-semibold">
                        {ui('myListings')}
                      </Typography>
                      <Typography as="p" className="text-sm text-muted-foreground">
                        {dashboard.metrics.openOffers} {ui('openOffersNeedAttention')}
                      </Typography>
                    </div>
                    <div className="flex flex-nowrap gap-1.5 sm:gap-2" data-testid="marketplace-listing-actions">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="rounded-full max-sm:has-[>svg]:px-3"
                        title={ui('pause')}
                        disabled={!selected.length}
                        onClick={() => updateListingState(selected, 'paused')}
                      >
                        <Pause className="size-4" />
                        <span className="max-sm:sr-only">{ui('pause')}</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="rounded-full max-sm:has-[>svg]:px-3"
                        title={ui('activate')}
                        disabled={!selected.length || sellingHeld}
                        onClick={() => updateListingState(selected, 'active')}
                      >
                        <Play className="size-4" />
                        <span className="max-sm:sr-only">{ui('activate')}</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="rounded-full max-sm:has-[>svg]:px-3"
                        title={ui('export')}
                        onClick={exportCsv}
                      >
                        <Download className="size-4" />
                        <span className="max-sm:sr-only">{ui('export')}</span>
                      </Button>
                      {anyNeedsRegistration && (
                        <Button
                          size="sm"
                          variant="secondary"
                          className="rounded-full max-sm:has-[>svg]:px-3"
                          title={ui('registerForCheckout')}
                          disabled={
                            selectedNeedingRegistration.length === 0 || sellingHeld || dashboard.registering !== null
                          }
                          onClick={() => void dashboard.registerListings(selectedNeedingRegistration)}
                        >
                          <BadgeCheck className="size-4" />
                          <span className="max-sm:sr-only">
                            {dashboard.registering
                              ? ui('registeringDoneTotal', {
                                  done: String(dashboard.registering.done),
                                  total: String(dashboard.registering.total),
                                })
                              : ui('registerSelected')}
                          </span>
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        className="rounded-full text-destructive max-sm:has-[>svg]:px-3"
                        disabled={!selected.length}
                        onClick={() => void requestDelete(selected)}
                      >
                        <Trash2 className="size-4" />
                        <span className="max-sm:sr-only">{ui('delete')}</span>
                      </Button>
                    </div>
                  </div>

                  <SettingsSectionContent
                    className={dashboard.listings.length === 0 ? 'border-0 shadow-none' : undefined}
                  >
                    {dashboard.listings.length === 0 ? (
                      <div className="flex min-h-48 flex-col items-center justify-center rounded-md bg-card/40 p-6 text-center">
                        <ShoppingBag className="mb-4 size-10 text-muted-foreground" />
                        <Heading level={3} size="md">
                          {ui('noListingsYet')}
                        </Heading>
                        <Typography as="p" className="mt-2 text-muted-foreground">
                          {ui('letSCreateAListingToSellYour')}
                        </Typography>
                        <div className="mt-6">
                          <SellAnItemControl
                            label={ui('createAListing')}
                            variant="secondary"
                            needsApproval={needsSellingApproval}
                            approvalVisible={showSellingApproval}
                            onRequestApproval={() => setShowSellingApproval(true)}
                            disabled={sellingHeld}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-[minmax(0,1fr)] gap-3 p-3">
                        <MarketplaceListingFilterBar
                          table={table}
                          counts={facetCounts}
                          states={listingStates}
                          sourcesReady={dashboard.sourcesReady}
                        />
                        <ListingSelectionBanner
                          pageSelected={pageSelectedCount}
                          pageSize={pageIds.length}
                          matching={visibleRows.length}
                          selected={selected.length}
                          allMatchingSelected={allMatchingSelected}
                          onSelectAllMatching={() => setSelectedIds(visibleRows.map((row) => row.id))}
                          onClear={() => setSelectedIds([])}
                        />
                        {visibleRows.length === 0 ? (
                          <div
                            className="flex min-h-32 flex-col items-center justify-center gap-3 rounded-md bg-card/40 p-6 text-center"
                            data-testid="listing-filter-empty"
                          >
                            <Typography as="p" className="text-muted-foreground">
                              {ui('noListingsMatchTheseFilters')}
                            </Typography>
                            <Button size="sm" variant="secondary" className="rounded-full" onClick={table.clearFilters}>
                              {ui('clearFilters')}
                            </Button>
                          </div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full min-w-2xl text-left text-sm">
                              <thead className="text-muted-foreground">
                                <tr className="border-b">
                                  <th className="p-3">
                                    <Checkbox
                                      checked={
                                        pageSelectedCount === pageIds.length && pageIds.length > 0
                                          ? true
                                          : pageSelectedCount > 0
                                            ? 'indeterminate'
                                            : false
                                      }
                                      onCheckedChange={(next) =>
                                        setSelectedIds((current) =>
                                          next === true
                                            ? [...new Set([...current, ...pageIds])]
                                            : current.filter((id) => !pageIds.includes(id)),
                                        )
                                      }
                                      aria-label={ui('selectAllListingsOnThisPage')}
                                    />
                                  </th>
                                  <SortableHeader
                                    sortKey="title"
                                    active={table.query.sort}
                                    dir={table.query.dir}
                                    onSort={(sort, dir) => table.update({ sort, dir })}
                                  >
                                    {ui('listing')}
                                  </SortableHeader>
                                  <SortableHeader
                                    sortKey="state"
                                    active={table.query.sort}
                                    dir={table.query.dir}
                                    onSort={(sort, dir) => table.update({ sort, dir })}
                                  >
                                    {ui('state')}
                                  </SortableHeader>
                                  <th className="p-3">{ui('format')}</th>
                                  <SortableHeader
                                    sortKey="inventory"
                                    active={table.query.sort}
                                    dir={table.query.dir}
                                    onSort={(sort, dir) => table.update({ sort, dir })}
                                  >
                                    {ui('inventory')}
                                  </SortableHeader>
                                  <SortableHeader
                                    sortKey="price"
                                    active={table.query.sort}
                                    dir={table.query.dir}
                                    onSort={(sort, dir) => table.update({ sort, dir })}
                                  >
                                    {ui('price')}
                                  </SortableHeader>
                                  <th className="p-3">
                                    <span className="sr-only">{ui('actions')}</span>
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {listingPage.rows.map((row) => {
                                  const listing = listingsById.get(row.id);
                                  if (!listing) return null;
                                  const checked = selectedSet.has(listing.id);
                                  return (
                                    <tr key={listing.id} className="border-b last:border-0">
                                      <td className="p-3">
                                        <Checkbox
                                          checked={checked}
                                          onCheckedChange={(next) =>
                                            setSelectedIds((current) =>
                                              next
                                                ? [...current, listing.id]
                                                : current.filter((id) => id !== listing.id),
                                            )
                                          }
                                          aria-label={ui('selectTitle', { title: String(listing.record.title) })}
                                        />
                                      </td>
                                      <td className="p-3">
                                        <div className="flex items-center gap-3">
                                          <ListingThumbnail
                                            mediaUrls={listing.record.media
                                              .filter(({ type }) => type === 'image')
                                              .map(({ url }) => url)}
                                            title={listing.record.title}
                                          />
                                          <Link
                                            href={getMarketplaceListingRoute(listing.seller_id, listing.listing_id)}
                                            overrideDefaults
                                            className="font-semibold hover:text-brand hover:underline"
                                          >
                                            {listing.record.title}
                                          </Link>
                                        </div>
                                      </td>
                                      <td className="p-3">
                                        <Badge variant="secondary">{row.state}</Badge>
                                      </td>
                                      <td className="p-3">{listing.format.replace('_', ' ')}</td>
                                      <td className="p-3">{dashboard.listingStockLabel(listing)}</td>
                                      <td className="p-3">
                                        {/* The record's own price money: the model row's
                                    `price_minor` has no exponent column, and
                                    assuming 2 misstates bitcoin-priced listings. */}
                                        {formatCommerceMoney(
                                          listing.record.sale.format === 'fixed_price'
                                            ? listing.record.sale.unitPrice
                                            : listing.record.sale.startingPrice,
                                          displayLocale,
                                        )}
                                      </td>
                                      <td className="p-3">
                                        <div className="flex flex-wrap gap-1">
                                          {sellingHeld ? (
                                            <Button size="sm" variant="ghost" className="rounded-full" disabled>
                                              <PencilLine className="size-4" />
                                              {ui('edit')}
                                            </Button>
                                          ) : (
                                            <Button asChild size="sm" variant="ghost" className="rounded-full">
                                              <Link
                                                href={getMarketplaceListingEditRoute(
                                                  listing.seller_id,
                                                  listing.listing_id,
                                                )}
                                                overrideDefaults
                                              >
                                                <PencilLine className="size-4" />
                                                {ui('edit')}
                                              </Link>
                                            </Button>
                                          )}
                                          <Button
                                            size="sm"
                                            variant="ghost"
                                            className="rounded-full"
                                            disabled={sellingHeld || duplicatingId === listing.listing_id}
                                            onClick={() => {
                                              void requestDuplicate(listing.listing_id);
                                            }}
                                          >
                                            <Copy className="size-4" />
                                            {ui('duplicate')}
                                          </Button>
                                          <Button
                                            size="sm"
                                            variant="ghost"
                                            className="rounded-full text-destructive"
                                            aria-label={ui('deleteTitle', { title: String(listing.record.title) })}
                                            onClick={() => void requestDelete([listing.id])}
                                          >
                                            <Trash2 className="size-4" />
                                            {ui('delete')}
                                          </Button>
                                          {dashboard.needsRegistration(listing) && (
                                            <Button
                                              size="sm"
                                              variant="secondary"
                                              className="rounded-full"
                                              disabled={sellingHeld || dashboard.registering !== null}
                                              onClick={() =>
                                                void dashboard.retryListingRegistration(listing.listing_id)
                                              }
                                            >
                                              {ui('registerForCheckout')}
                                            </Button>
                                          )}
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                        <ListingPagination page={listingPage} onPage={(page) => table.update({ page })} />
                      </div>
                    )}
                  </SettingsSectionContent>
                </CardContent>
              )}
            </Card>
          </>
        )}
        <MarketplaceSessionConnectDialog
          intent="sell"
          open={showSellingApproval}
          onOpenChange={setShowSellingApproval}
          hideTrigger
          onConnected={() => router.push(MARKETPLACE_ROUTES.SELL)}
        />
        {pendingStateChange && (
          <MarketplaceSessionConnectDialog
            intent="sell"
            autoOpen
            onConnected={async () => {
              const pending = pendingStateChange;
              setPendingStateChange(null);
              await dashboard.updateListingState(pending.listingIds, pending.state);
            }}
          />
        )}
      </Container>
      <MarketplaceListingDeleteDialog controller={deleting} />
      <Dialog
        open={pendingDuplicateId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPendingDuplicateId(null);
            setPendingUnsavedDraftId(null);
          }
        }}
      >
        <DialogContent className="w-xl" hiddenTitle="Replace your unsaved draft?">
          <DialogHeader>
            <DialogTitle>{ui('replaceYourUnsavedDraft')}</DialogTitle>
          </DialogHeader>
          <Typography className="text-base tracking-wide text-foreground-strong/80">
            {ui('duplicatingThisListingWillReplaceTheUnsavedDraft')}
          </Typography>
          <DialogFooter>
            <Button
              variant="outline"
              size="lg"
              onClick={() => {
                setPendingDuplicateId(null);
                setPendingUnsavedDraftId(null);
              }}
            >
              {ui('keep')}
            </Button>
            <Button
              variant="destructive"
              size="lg"
              onClick={() => {
                const listingId = pendingDuplicateId;
                const unsavedDraftId = pendingUnsavedDraftId;
                setPendingDuplicateId(null);
                setPendingUnsavedDraftId(null);
                if (listingId) void runDuplicate(listingId, true, unsavedDraftId ?? undefined);
              }}
            >
              {ui('replace')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MarketplaceContentLayout>
  );
}

/** A selling page's link in the shop actions: a plain link, or off while selling is held. */
function SellingNavLink({ held, href, children }: { held: boolean; href: string; children: React.ReactNode }) {
  if (held) {
    return (
      <Button variant="secondary" size="sm" className="rounded-full text-xs font-bold" disabled>
        {children}
      </Button>
    );
  }
  return (
    <Button asChild variant="secondary" size="sm" className="rounded-full text-xs font-bold">
      <Link href={href} overrideDefaults>
        {children}
      </Link>
    </Button>
  );
}

function SellAnItemControl({
  label = 'Sell an item',
  variant = 'default',
  size = 'default',
  needsApproval,
  approvalVisible,
  onRequestApproval,
  disabled = false,
}: {
  label?: string;
  variant?: 'default' | 'secondary';
  size?: 'default' | 'sm';
  needsApproval: boolean;
  approvalVisible: boolean;
  onRequestApproval: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {disabled ? (
        <Button
          variant={variant}
          size={size}
          className={size === 'sm' ? 'rounded-full text-xs font-bold' : 'rounded-full'}
          disabled
        >
          <Plus className="size-4" aria-hidden="true" />
          {label}
        </Button>
      ) : needsApproval ? (
        <Button
          variant={variant}
          size={size}
          className={size === 'sm' ? 'rounded-full text-xs font-bold' : 'rounded-full'}
          onClick={onRequestApproval}
          aria-expanded={approvalVisible}
          aria-haspopup="dialog"
        >
          <Plus className="size-4" aria-hidden="true" />
          {label}
        </Button>
      ) : (
        <Button
          asChild
          variant={variant}
          size={size}
          className={size === 'sm' ? 'rounded-full text-xs font-bold' : 'rounded-full'}
        >
          <Link href={MARKETPLACE_ROUTES.SELL} overrideDefaults>
            <Plus className="size-4" aria-hidden="true" />
            {label}
          </Link>
        </Button>
      )}
    </div>
  );
}

type DashboardMetrics = ReturnType<typeof useMarketplaceSellerDashboard>['metrics'];

function dashboardKpis(metrics: DashboardMetrics, locale: string) {
  return [
    { label: 'activeListings', value: metrics.activeListings, icon: ShoppingBag },
    { label: 'inventory', value: metrics.totalInventory, icon: Package },
    { label: 'lowStock', value: metrics.lowStock, icon: Package },
    { label: 'paidOrders', value: metrics.paidOrders, icon: Banknote },
    {
      // In sandbox mode this number is simulated and must say so; in the
      // durable modes it reflects real orders. One figure per pricing asset.
      label: getCommerceAdapterMode() === 'sandbox' ? 'sandboxRevenue' : 'revenue',
      value: metrics.revenue.length
        ? metrics.revenue.map((money) => formatCommerceMoney(money, locale)).join(' + ')
        : formatCommerceMoney({ amountMinor: 0, currency: 'USD', exponent: 2 }, locale),
      icon: TrendingUp,
    },
  ];
}

function ListingThumbnail({ mediaUrls, title }: { mediaUrls: readonly string[]; title: string }) {
  const ui = useTranslations('MarketplaceDashboard');
  const [failed, setFailed] = useState(false);
  const mediaUrl = useMarketplaceFirstMediaUrl(mediaUrls);

  if (mediaUrl !== null && !failed) {
    return (
      <div className="relative size-10 shrink-0 overflow-hidden rounded-lg border bg-card">
        <Image
          src={mediaUrl}
          alt={ui('titleThumbnail', { title: String(title) })}
          fill
          sizes="40px"
          className="absolute inset-0 object-cover object-center"
          onError={() => setFailed(true)}
        />
      </div>
    );
  }

  return (
    <div
      className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground"
      aria-label={ui('noThumbnailForTitle', { title: String(title) })}
    >
      <ImageIcon className="size-4" />
    </div>
  );
}
