'use client';

import { Fragment, useState } from 'react';
import { ImageIcon, Package, Play, RefreshCw, ShoppingBag, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { getMarketplaceListingRoute, MARKETPLACE_ROUTES } from '@/app/routes';
import type { InventoryBoardRow, InventoryBoardVariant } from '@/application/commerce/inventory';
import { Badge } from '@/atoms/Badge/Badge';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Checkbox } from '@/atoms/Checkbox/Checkbox';
import { Container } from '@/atoms/Container/Container';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/atoms/Dialog/Dialog';
import { Heading } from '@/atoms/Heading/Heading';
import { Image } from '@/atoms/Image/Image';
import { Input } from '@/atoms/Input/Input';
import { Link } from '@/atoms/Link/Link';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { useMarketplaceInventory } from '@/hooks/useMarketplaceInventory/useMarketplaceInventory';
import { useMarketplaceInventoryImport } from '@/hooks/useMarketplaceInventoryImport/useMarketplaceInventoryImport';
import { useStoreListingAutoLink } from '@/hooks/useStoreListingAutoLink/useStoreListingAutoLink';
import { cn } from '@/libs/utils/utils';
import { BackToMyShop } from '@/molecules/Marketplace/BackToMyShop';
import { SettingsSectionContent } from '@/molecules/Settings/SettingsSectionContent/SettingsSectionContent';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceInventoryGrantBanner } from '@/organisms/Marketplace/MarketplaceInventoryGrantBanner';
import { MarketplaceInventoryImport } from '@/organisms/Marketplace/MarketplaceInventoryImport';
import { MarketplaceSectionNav } from '@/organisms/Marketplace/MarketplaceSectionNav';
import { MarketplaceSessionRequiredCard } from '@/organisms/Marketplace/MarketplaceSessionRequiredCard';

export const INVENTORY_PAGE_SIZE = 50;

export function MarketplaceInventory() {
  const productText = useTranslations('ProductCopy');
  const ui = useTranslations('MarketplaceInventory');
  const board = useMarketplaceInventory();
  const importer = useMarketplaceInventoryImport(board.sellerPubky ?? null);
  const storeLinks = useStoreListingAutoLink();
  const [editing, setEditing] = useState<{ row: InventoryBoardRow; size?: InventoryBoardVariant } | null>(null);
  const [target, setTarget] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [page, setPage] = useState(1);

  const rows = board.load.status === 'ready' ? board.load.rows : [];
  const totalPages = Math.max(1, Math.ceil(rows.length / INVENTORY_PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageStart = (currentPage - 1) * INVENTORY_PAGE_SIZE;
  const visibleRows = rows.slice(pageStart, pageStart + INVENTORY_PAGE_SIZE);
  const pageEnd = pageStart + visibleRows.length;

  return (
    <MarketplaceContentLayout disableMainContentOverflow className="pb-28 lg:pb-16">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <MarketplaceSectionNav />
        <BackToMyShop />
        <div>
          <Heading level={1} size="xl" className="text-4xl sm:text-6xl">
            {ui('inventory')}
          </Heading>
          <Typography as="p" className="mt-3 max-w-2xl text-muted-foreground">
            {ui('trackAvailableReservedAndSoldStockReservedItems')}
          </Typography>
          {(board.load.status === 'ready' || board.load.status === 'empty') && (
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                className="rounded-full"
                variant="secondary"
                onClick={() => {
                  importer.reset();
                  setImportOpen(true);
                }}
              >
                <Upload className="size-4" />
                {ui('import')}
              </Button>
              <Button asChild className="rounded-full" variant="secondary">
                <Link href={MARKETPLACE_ROUTES.INVENTORY_AUTOMATIONS} overrideDefaults>
                  {ui('automations')}
                </Link>
              </Button>
            </div>
          )}
        </div>

        <div data-surface="inventory-studio" data-testid="inventory-studio" data-load-status={board.load.status}>
          {board.isLoading ? (
            <Skeleton className="h-48 w-full" />
          ) : board.load.status === 'durable-unavailable' ? (
            <Card className="rounded-md p-0">
              <CardContent className="flex flex-col gap-2 p-6">
                <Typography as="p" className="font-semibold">
                  {ui('inventoryManagementIsUnavailableHere')}
                </Typography>
                <Typography as="p" className="text-sm text-muted-foreground">
                  {ui('sandboxModeCannotHonestlyShowReservedAndSold')}
                </Typography>
              </CardContent>
            </Card>
          ) : board.load.status === 'unauthenticated' ? (
            <Card className="rounded-md p-0">
              <CardContent className="p-6">
                <Typography as="p" className="text-sm text-muted-foreground">
                  {ui('signInToManageInventory')}
                </Typography>
              </CardContent>
            </Card>
          ) : board.load.status === 'session-required' ? (
            <MarketplaceSessionRequiredCard onConnected={() => void board.refresh()} />
          ) : board.load.status === 'grant-needed' ? (
            <MarketplaceInventoryGrantBanner onConnected={() => void board.refresh()} />
          ) : board.load.status === 'error' ? (
            <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-6">
              <Heading level={3} size="md">
                {ui('inventoryCouldNotBeLoaded')}
              </Heading>
              <Typography as="p" className="mt-2 text-muted-foreground">
                {board.load.message}
              </Typography>
            </div>
          ) : board.load.status === 'empty' ? (
            <div className="flex min-h-48 flex-col items-center justify-center rounded-md bg-card/40 p-6 text-center">
              <ShoppingBag className="mb-4 size-10 text-muted-foreground" />
              <Heading level={3} size="md">
                {ui('noInventoryOnTheServiceYet')}
              </Heading>
              <Typography as="p" className="mt-2 text-muted-foreground">
                {ui('publishAListingThenItAppearsHereWith')}
              </Typography>
              <Button asChild className="mt-4 rounded-full">
                <Link href={MARKETPLACE_ROUTES.SELL} overrideDefaults>
                  {ui('sellAnItem')}
                </Link>
              </Button>
            </div>
          ) : (
            <Card className="rounded-md p-0 shadow-lg">
              <CardContent className="min-w-0 p-6">
                <SettingsSectionContent className="overflow-x-auto">
                  <table className="w-full min-w-[52rem] text-left text-sm">
                    <thead>
                      <tr className="border-b border-border text-muted-foreground">
                        <th className="p-3 font-medium">
                          <Checkbox
                            aria-label={ui('selectAllListings')}
                            checked={selected.length > 0 && selected.length === rows.length}
                            onCheckedChange={(checked) => {
                              setSelected(checked === true ? rows.map((entry) => entry.listingId) : []);
                            }}
                          />
                        </th>
                        <th className="p-3 font-medium">{ui('listing')}</th>
                        <th className="p-3 font-medium">{ui('state')}</th>
                        <th className="p-3 font-medium">{ui('format')}</th>
                        <th className="p-3 font-medium">{ui('drop')}</th>
                        <th className="p-3 font-medium">{ui('stock')}</th>
                        <th className="p-3 font-medium">{ui('revision')}</th>
                        <th className="p-3 font-medium">{ui('sync')}</th>
                        <th className="p-3 font-medium">{ui('actions')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleRows.map((entry) => (
                        <Fragment key={entry.listingId}>
                          <tr className={cn('border-b border-border last:border-0', entry.variants && 'border-b-0')}>
                            <td className="p-3">
                              <Checkbox
                                aria-label={ui('selectTitle', { title: String(entry.title) })}
                                checked={selected.includes(entry.listingId)}
                                onCheckedChange={(checked) => {
                                  setSelected((current) =>
                                    checked === true
                                      ? [...current, entry.listingId]
                                      : current.filter((id) => id !== entry.listingId),
                                  );
                                }}
                              />
                            </td>
                            <td className="p-3">
                              <div className="flex items-center gap-3">
                                {entry.thumbUrl ? (
                                  <div className="relative size-10 shrink-0 overflow-hidden rounded-md">
                                    <Image
                                      src={entry.thumbUrl}
                                      alt=""
                                      fill
                                      sizes="40px"
                                      className="object-cover object-center"
                                    />
                                  </div>
                                ) : (
                                  <div className="flex size-10 items-center justify-center rounded-md bg-muted">
                                    <ImageIcon className="size-4 text-muted-foreground" />
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-2">
                                  <Link
                                    href={getMarketplaceListingRoute(entry.sellerPubky, entry.listingId)}
                                    overrideDefaults
                                    className="font-medium hover:text-brand hover:underline"
                                  >
                                    {entry.title}
                                  </Link>
                                  {entry.recordStatus === 'unavailable' ? (
                                    <Badge variant="outline" data-testid={`inventory-unavailable-${entry.listingId}`}>
                                      {ui('unavailable')}
                                    </Badge>
                                  ) : null}
                                </div>
                              </div>
                            </td>
                            <td className="p-3">
                              <Badge variant="secondary" data-testid={`inventory-state-${entry.listingId}`}>
                                {entry.listingState ?? entry.state}
                              </Badge>
                            </td>
                            <td className="p-3">{entry.format}</td>
                            <td className="p-3">{entry.dropId ?? '—'}</td>
                            <td className="p-3">
                              <div className="flex flex-col gap-0.5" data-testid={`inventory-stock-${entry.listingId}`}>
                                {entry.madeToOrder && !entry.variants ? (
                                  <span>
                                    <span className="font-medium">{productText('madeToOrder')}</span>
                                    <span className="text-muted-foreground"> {ui('stockFollowsYourStore')}</span>
                                  </span>
                                ) : (
                                  <span>
                                    <span className="font-medium">
                                      {entry.unlimited ? productText('unlimited') : entry.available}
                                    </span>
                                    <span className="text-muted-foreground"> {ui('avail')}</span>
                                  </span>
                                )}
                                <span className="text-muted-foreground">
                                  {entry.reserved} {ui('reserved')} {entry.sold} {ui('sold')}
                                  {entry.unlimited || (entry.madeToOrder && !entry.variants)
                                    ? ''
                                    : ui('totalTotal', { total: String(entry.total) })}
                                </span>
                                {entry.reserved > 0 && (
                                  <span className="text-xs text-muted-foreground">
                                    {ui('heldForABuyerNotAvailableToSell')}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="p-3">{entry.serverRevision}</td>
                            <td className="p-3">
                              {entry.sync === 'missing' ? (
                                <Typography as="p" className="text-sm text-muted-foreground">
                                  {entry.syncMessage ?? ui('publishedNotYetRegisteredForCheckout')}
                                </Typography>
                              ) : (
                                ui('synced')
                              )}
                            </td>
                            <td className="p-3">
                              <div className="flex flex-wrap gap-2">
                                {!entry.variants && !entry.madeToOrder && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    className="rounded-full"
                                    disabled={board.pendingListingId === entry.listingId}
                                    onClick={() => {
                                      setEditing({ row: entry });
                                      setTarget(String(entry.available));
                                    }}
                                  >
                                    <Package className="size-4" />
                                    {ui('setStock')}
                                  </Button>
                                )}
                                {entry.listingState === 'paused' && entry.format === 'fixed_price' && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    className="rounded-full"
                                    disabled={board.pendingListingId === entry.listingId}
                                    onClick={() => void board.relist(entry)}
                                  >
                                    <Play className="size-4" />
                                    {ui('relist')}
                                  </Button>
                                )}
                                {entry.sync === 'missing' && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    className="rounded-full"
                                    onClick={() => void board.retrySync(entry)}
                                  >
                                    <RefreshCw className="size-4" />
                                    {ui('retry')}
                                  </Button>
                                )}
                              </div>
                              {board.conflictListingId === entry.listingId && (
                                <Typography as="p" className="mt-2 text-sm text-muted-foreground" role="status">
                                  {ui('stockChangedSinceThisPageLoadedRefreshAnd')}
                                </Typography>
                              )}
                            </td>
                          </tr>
                          {entry.variants?.map((size, index) => (
                            <tr
                              key={size.variantId}
                              data-testid={`inventory-size-${entry.listingId}-${size.variantId}`}
                              className={cn(
                                'text-xs',
                                index === (entry.variants?.length ?? 0) - 1 && 'border-b border-border',
                              )}
                            >
                              <td className="px-3 py-1.5" />
                              <td className="px-3 py-1.5 pl-16" colSpan={4}>
                                <span className={cn('font-medium', !size.enabled && 'text-muted-foreground')}>
                                  {size.label}
                                </span>
                                {!size.enabled ? (
                                  <Badge variant="outline" className="ml-2">
                                    {ui('withdrawn')}
                                  </Badge>
                                ) : size.madeToOrder ? (
                                  <Badge variant="secondary" className="ml-2">
                                    {productText('madeToOrder')}
                                  </Badge>
                                ) : size.soldOut ? (
                                  <Badge variant="outline" className="ml-2">
                                    {ui('soldOut')}
                                  </Badge>
                                ) : null}
                              </td>
                              <td className="px-3 py-1.5" data-testid={`inventory-size-stock-${size.variantId}`}>
                                {size.madeToOrder ? (
                                  <span className="text-muted-foreground">
                                    {ui('stockFollowsYourStore2')} {size.reserved} {ui('reserved')} {size.sold}{' '}
                                    {ui('sold')}
                                  </span>
                                ) : (
                                  <>
                                    <span className="font-medium">{size.available}</span>
                                    <span className="text-muted-foreground">
                                      {' '}
                                      {ui('avail2')} {size.reserved} {ui('reserved')} {size.sold} {ui('sold2')}{' '}
                                      {size.total} {ui('total')}
                                    </span>
                                  </>
                                )}
                              </td>
                              <td className="px-3 py-1.5" colSpan={2} />
                              <td className="px-3 py-1.5">
                                {size.enabled && !size.madeToOrder && (
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    className="h-7 rounded-full"
                                    aria-label={ui('setStockForTitleLabel', {
                                      title: String(entry.title),
                                      label: String(size.label),
                                    })}
                                    disabled={board.pendingListingId === entry.listingId}
                                    onClick={() => {
                                      setEditing({ row: entry, size });
                                      setTarget(String(size.available));
                                    }}
                                  >
                                    <Package className="size-3.5" />
                                    {ui('setStock')}
                                  </Button>
                                )}
                              </td>
                            </tr>
                          ))}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </SettingsSectionContent>
                {rows.length > INVENTORY_PAGE_SIZE && (
                  <div
                    className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-sm text-muted-foreground"
                    data-testid="inventory-pagination"
                  >
                    <Typography as="p" className="text-sm text-muted-foreground">
                      {ui('showingListingsRange', {
                        start: pageStart + 1,
                        end: pageEnd,
                        total: rows.length,
                      })}
                    </Typography>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        className="rounded-full"
                        disabled={currentPage <= 1}
                        onClick={() => setPage(currentPage - 1)}
                      >
                        {ui('previous')}
                      </Button>
                      <span className="px-2 text-xs font-medium text-foreground">
                        {ui('pageOfTotal', { current: currentPage, total: totalPages })}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="rounded-full"
                        disabled={currentPage >= totalPages}
                        onClick={() => setPage(currentPage + 1)}
                      >
                        {ui('next')}
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      </Container>

      <Dialog
        open={importOpen}
        onOpenChange={(open) => {
          setImportOpen(open);
          if (!open) importer.reset();
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto border-border bg-popover">
          <DialogHeader>
            <DialogTitle>{ui('importListings')}</DialogTitle>
          </DialogHeader>
          <MarketplaceInventoryImport
            step={importer.step}
            scene={importer.scene}
            fileName={importer.fileName}
            message={importer.message}
            counts={importer.counts}
            {...(importer.listingCount === undefined ? {} : { listingCount: importer.listingCount })}
            progress={importer.progress}
            progressPhase={importer.progressPhase}
            batchInfo={importer.batchInfo}
            waitSeconds={importer.waitSeconds}
            photoPlan={importer.photoPlan}
            unfinished={importer.unfinished}
            onResumeUnfinished={() => void importer.resumeUnfinished()}
            confirmingDiscard={importer.confirmingDiscard}
            onAskDiscardUnfinished={importer.askDiscardUnfinished}
            onKeepUnfinished={importer.keepUnfinished}
            onDiscardUnfinished={() => void importer.discardUnfinished()}
            fetchPhase={importer.fetchPhase}
            store={{ control: importer.storeForm.control, onSubmit: () => void importer.submitStoreUrl() }}
            busy={importer.busy}
            publishDisabledReason={importer.publishDisabledReason}
            publishNotice={importer.publishNotice}
            lossSummary={importer.lossSummary}
            settings={
              importer.format
                ? {
                    control: importer.form.control,
                    currencyOptions: importer.currencyOptions,
                    conditionOptions: importer.conditionOptions,
                    format: importer.format,
                    onApply: () => void importer.applySettings(),
                    onChooseFreeShipping: () => void importer.chooseFreeShipping(),
                  }
                : undefined
            }
            onDownloadLossReport={importer.downloadLossReport}
            onFile={(file) => void importer.planFile(file)}
            onPublish={() => void importer.publish().then(storeLinks.run)}
            onResume={() => void importer.resume().then(storeLinks.run)}
            onConfirmConflict={() => void importer.confirmConflict()}
            onDiscardConflict={() => void importer.discardConflict()}
            onDownloadResult={() => void importer.downloadResult()}
            onExportListings={() => void importer.exportListings()}
            onExportOrders={() => void importer.exportOrders()}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="border-border bg-popover">
          <DialogHeader>
            <DialogTitle>{ui('setAvailableStock')}</DialogTitle>
          </DialogHeader>
          {editing && (
            <>
              <Typography as="p" className="text-sm text-muted-foreground">
                {editing.row.title}
                {editing.size ? `, ${editing.size.label}` : ''}
                {ui('reserved2')} {(editing.size ?? editing.row).reserved}{' '}
                {ui('staysReservedSettingAvailableCannotGoBelow0')}
              </Typography>
              <Input
                theme="dashed"
                type="number"
                min={0}
                value={target}
                onChange={(event) => setTarget(event.target.value)}
                aria-label={ui('availableQuantity')}
              />
              <DialogFooter>
                <Button variant="secondary" className="rounded-full" onClick={() => setEditing(null)}>
                  {ui('cancel')}
                </Button>
                <Button
                  className="rounded-full"
                  disabled={board.pendingListingId === editing.row.listingId}
                  onClick={async () => {
                    const parsed = Number.parseInt(target, 10);
                    await board.setAvailable(editing.row, parsed, editing.size?.variantId);
                    setEditing(null);
                  }}
                >
                  {ui('save')}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </MarketplaceContentLayout>
  );
}
