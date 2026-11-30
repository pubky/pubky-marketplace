'use client';

import { useTranslations } from 'next-intl';
import type { Control } from 'react-hook-form';
import { Button } from '@/atoms/Button/Button';
import { Input } from '@/atoms/Input/Input';
import { Typography } from '@/atoms/Typography/Typography';
import { IMPORT_IMAGE_RATE_LIMIT_BYTES, IMPORT_IMAGE_RATE_LIMIT_BYTES_WINDOW_MS } from '@/config/import-image';
import type { ImportStoreUrlFormData } from '@/hooks/useMarketplaceInventoryImport/useMarketplaceInventoryImport.types';
import { ControlledInputField } from '@/molecules/ControlledInputField/ControlledInputField';
import { ProgressSteps } from '@/molecules/ProgressSteps/ProgressSteps';
import type { ImportLossSummary } from '@/pipes/commerce/import-loss-report';
import { MarketplaceInventoryImportLossReport } from './MarketplaceInventoryImportLossReport';
import {
  type InventoryImportSettingsProps,
  MarketplaceInventoryImportSettings,
} from './MarketplaceInventoryImportSettings';

export const IMPORT_WIZARD_STEPS = 6;

const PHOTO_ALLOWANCE_MB = IMPORT_IMAGE_RATE_LIMIT_BYTES / (1024 * 1024);
const PHOTO_WINDOW_MINUTES = IMPORT_IMAGE_RATE_LIMIT_BYTES_WINDOW_MS / 60_000;

export type InventoryImportScene =
  | 'upload'
  | 'validation'
  | 'fetch'
  | 'map'
  | 'dry-run'
  | 'progress'
  | 'result'
  | 'parse-fail'
  | 'limit'
  | 'conflict'
  | 'mixed';

export type InventoryImportDryRunCounts = {
  create: number;
  update: number;
  end: number;
  unchanged: number;
  conflict: number;
};

export type MarketplaceInventoryImportProps = {
  step: number;
  scene: InventoryImportScene;
  fileName?: string;
  message?: string;
  counts?: InventoryImportDryRunCounts;
  /**
   * Listings the publish saves. The counts are rows, one per variant, so a
   * product with four sizes is four rows and one listing; when the two differ
   * the dry run and the progress name both.
   */
  listingCount?: number;
  progress?: { done: number; total: number };
  /** `photos` while product photos are fetched and saved, then `listings` while they are published. */
  progressPhase?: 'photos' | 'listings';
  mappingHeaders?: readonly string[];
  /** While photos load in more than one batch: the batch under way and how many there are. */
  batchInfo?: { batch: number; batches: number };
  /** Seconds left while the photo service asks us to wait before loading more; null or absent when not waiting. */
  waitSeconds?: number | null;
  /** An import that was started and not finished, offered for resume or discard on the upload step. */
  unfinished?: { listings: { done: number; total: number }; photosLeft: number };
  /** The seller pressed Discard and is being asked to confirm. */
  confirmingDiscard?: boolean;
  /** What publishing will load: photos and batches, shown in the dry run. */
  photoPlan?: { count: number; batches: number; pauses?: number };
  /** `pages` while a store's product list is read, then `variations` while each variable product's options are. */
  fetchPhase?: 'pages' | 'variations';
  /** Reading a WooCommerce store by its address, next to the file upload. */
  store?: {
    control: Control<ImportStoreUrlFormData>;
    onSubmit: () => void;
  };
  /** Import settings for a WooCommerce or Shopify export; omitted for canonical files. */
  settings?: InventoryImportSettingsProps;
  lossSummary?: ImportLossSummary;
  busy?: boolean;
  /** Why Publish is off (settings still to choose or to apply). */
  publishDisabledReason?: string;
  /** Why listings will be saved as paused: a publish gate blocks. */
  publishNotice?: {
    title: string;
    body: string;
    /** Listings that are live and stay live, with the line that says what to fix. */
    keptLive?: { line: string; titles: readonly string[]; total: number };
  };
  onFile?: (file: File) => void;
  onResumeUnfinished?: () => void;
  onAskDiscardUnfinished?: () => void;
  onKeepUnfinished?: () => void;
  onDiscardUnfinished?: () => void;
  onPublish?: () => void;
  onResume?: () => void;
  onConfirmConflict?: () => void;
  onDiscardConflict?: () => void;
  onDownloadResult?: () => void;
  onDownloadLossReport?: () => void;
  onExportListings?: () => void;
  onExportOrders?: () => void;
};

const SCENE_STEP: Record<InventoryImportScene, number> = {
  upload: 1,
  validation: 2,
  fetch: 2,
  map: 3,
  'dry-run': 4,
  progress: 5,
  result: 6,
  'parse-fail': 2,
  limit: 2,
  conflict: 5,
  mixed: 6,
};

export function MarketplaceInventoryImport({
  step,
  scene,
  fileName,
  message,
  counts,
  listingCount,
  progress,
  progressPhase = 'listings',
  batchInfo,
  waitSeconds = null,
  photoPlan,
  unfinished,
  confirmingDiscard = false,
  fetchPhase = 'pages',
  store,
  mappingHeaders = [],
  settings,
  lossSummary,
  busy = false,
  publishDisabledReason,
  publishNotice,
  onFile,
  onResumeUnfinished,
  onAskDiscardUnfinished,
  onKeepUnfinished,
  onDiscardUnfinished,
  onPublish,
  onResume,
  onConfirmConflict,
  onDiscardConflict,
  onDownloadResult,
  onDownloadLossReport,
  onExportListings,
  onExportOrders,
}: MarketplaceInventoryImportProps) {
  const ui = useTranslations('MarketplaceInventoryImport');
  const variantRows = counts ? counts.create + counts.update + counts.end : undefined;
  const rowsAreVariants = variantRows !== undefined && listingCount !== undefined && variantRows > listingCount;
  const currentStep = step || SCENE_STEP[scene];

  return (
    <div className="flex flex-col gap-4" data-surface="inventory-studio" data-testid="inventory-import">
      <ProgressSteps currentStep={currentStep} totalSteps={IMPORT_WIZARD_STEPS} />
      {scene === 'upload' && (
        <>
          {unfinished && (
            <div
              className="flex flex-col gap-2 rounded-md border border-input p-3"
              role="status"
              data-testid="inventory-import-unfinished"
            >
              <Typography as="p" className="text-sm font-medium">
                {ui('resumeYourUnfinishedImport')}
                {unfinished.listings.done} {ui('of')} {unfinished.listings.total} {ui('listings')}
                {unfinished.photosLeft > 0
                  ? ui('photosleftValue2Left', {
                      photosLeft: String(unfinished.photosLeft),
                      value2: String(unfinished.photosLeft === 1 ? 'photo' : 'photos'),
                    })
                  : ''}
                )
              </Typography>
              <Typography as="p" className="text-sm text-muted-foreground">
                {ui('itCarriesOnWhereItStoppedPhotosAlready')}
              </Typography>
              {confirmingDiscard ? (
                <>
                  <Typography as="p" className="text-sm font-medium" data-testid="inventory-import-discard-confirm">
                    {ui('discardTheUnfinishedImportListingsAlreadyPublishedStay')}
                  </Typography>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="destructive"
                      className="rounded-full"
                      disabled={busy}
                      onClick={onDiscardUnfinished}
                    >
                      {ui('discardImport')}
                    </Button>
                    <Button variant="secondary" className="rounded-full" disabled={busy} onClick={onKeepUnfinished}>
                      {ui('keepIt')}
                    </Button>
                  </div>
                </>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button className="rounded-full" disabled={busy} onClick={onResumeUnfinished}>
                    {ui('resume')}
                  </Button>
                  <Button variant="secondary" className="rounded-full" disabled={busy} onClick={onAskDiscardUnfinished}>
                    {ui('discard')}
                  </Button>
                </div>
              )}
            </div>
          )}
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('uploadAWoocommerceOrShopifyProductExportOr')}
          </Typography>
          <Input
            type="file"
            accept=".csv,.json,text/csv,application/json"
            aria-label={ui('importFile')}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onFile?.(file);
            }}
          />
          {store && (
            <form
              className="flex flex-col gap-2 rounded-md border border-input p-3"
              aria-label={ui('readAWoocommerceStore')}
              data-testid="inventory-import-store"
              onSubmit={(event) => {
                event.preventDefault();
                store.onSubmit();
              }}
            >
              <Typography as="h3" className="text-base font-semibold">
                {ui('fromAWoocommerceStoreUrl')}
              </Typography>
              <Typography as="p" className="text-sm text-muted-foreground">
                {ui('pasteYourShopAddressWeReadThePublic')}
              </Typography>
              <ControlledInputField
                name="storeUrl"
                control={store.control}
                label={ui('storeAddress')}
                placeholder="https://myshop.com"
                variant="default"
                size="md"
                disabled={busy}
              />
              <div>
                <Button type="submit" variant="secondary" className="rounded-full" disabled={busy}>
                  {ui('readMyStore')}
                </Button>
              </div>
            </form>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" className="rounded-full" onClick={onExportListings}>
              {ui('exportListingsCsv')}
            </Button>
            <Button variant="secondary" className="rounded-full" onClick={onExportOrders}>
              {ui('exportOrdersJson')}
            </Button>
          </div>
        </>
      )}
      {scene === 'validation' && (
        <Typography as="p" className="text-sm text-muted-foreground">
          {fileName ? ui('validatingFilename', { fileName: String(fileName) }) : ui('validatingTheFile')}
        </Typography>
      )}
      {scene === 'fetch' && (
        <Typography as="p" className="text-sm text-muted-foreground" data-testid="inventory-import-fetch">
          {fetchPhase === 'pages' ? ui('readingTheProductList') : ui('readingProductOptions')}
          {fileName ? ui('ofFilename', { fileName: String(fileName) }) : ''}… {progress?.done ?? 0} {ui('of')}{' '}
          {progress?.total ?? 0}.
        </Typography>
      )}
      {scene === 'map' && (
        <>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('canonicalColumnsMappedAutomaticallyNonCanonicalHeadersStay')}
          </Typography>
          {mappingHeaders.length > 0 && (
            <ul className="list-inside list-disc text-sm text-muted-foreground">
              {mappingHeaders.map((header) => (
                <li key={header}>{header}</li>
              ))}
            </ul>
          )}
        </>
      )}
      {scene === 'dry-run' && counts && (
        <>
          <Typography as="p" className="text-sm text-muted-foreground">
            {ui('dryRunFor')} {fileName ?? ui('thisFile')}
            {ui('nothingHasBeenPublished')}
          </Typography>
          {rowsAreVariants && (
            <Typography as="p" className="text-sm" data-testid="inventory-import-listing-size">
              {listingCount} {listingCount === 1 ? ui('listing') : ui('listings')} ({variantRows}{' '}
              {ui('variantsWillBeSaved')}
            </Typography>
          )}
          <ul className="grid grid-cols-2 gap-2 text-sm" data-testid="inventory-import-dry-run">
            <li>
              {ui('create')} {counts.create}
              {rowsAreVariants ? ' ' + ui('variants') : ''}
            </li>
            <li>
              {ui('update')} {counts.update}
              {rowsAreVariants ? ' ' + ui('variants') : ''}
            </li>
            <li>
              {ui('end')} {counts.end}
              {rowsAreVariants ? ' ' + ui('variants') : ''}
            </li>
            <li>
              {ui('unchanged')} {counts.unchanged}
            </li>
            <li>
              {ui('conflict')} {counts.conflict}
            </li>
          </ul>
          {photoPlan && (
            <Typography as="p" className="text-sm text-muted-foreground" data-testid="inventory-import-photo-plan">
              {photoPlan.count === 1 ? ui('1Photo') : ui('countPhotos', { count: String(photoPlan.count) })}{' '}
              {ui('willBeLoadedWhenYouPublish')}
              {photoPlan.batches > 1
                ? ui('inBatchesBatchesTheyLoadOneAfterAnother', { batches: String(photoPlan.batches) })
                : '.'}
              {photoPlan.pauses
                ? ui('atATypicalPhotoSizeThePhotoService', {
                    PHOTO_ALLOWANCE_MB: String(PHOTO_ALLOWANCE_MB),
                    PHOTO_WINDOW_MINUTES: String(PHOTO_WINDOW_MINUTES),
                    value3: String(photoPlan.pauses === 1 ? 'once' : `${photoPlan.pauses} times`),
                    PHOTO_WINDOW_MINUTES4: String(PHOTO_WINDOW_MINUTES),
                  })
                : photoPlan.batches > 1
                  ? ui('ifItsAllowancePhotoAllowanceMbMbEvery', {
                      PHOTO_ALLOWANCE_MB: String(PHOTO_ALLOWANCE_MB),
                      PHOTO_WINDOW_MINUTES: String(PHOTO_WINDOW_MINUTES),
                      PHOTO_WINDOW_MINUTES3: String(PHOTO_WINDOW_MINUTES),
                    })
                  : ''}
              {photoPlan.batches > 1 || photoPlan.pauses ? ' ' + ui('ifYouCloseThisWindowTheNextTime') : ''}
            </Typography>
          )}
          {settings && <MarketplaceInventoryImportSettings {...settings} busy={busy} />}
          {lossSummary && (
            <MarketplaceInventoryImportLossReport summary={lossSummary} onDownload={onDownloadLossReport} />
          )}
          {publishNotice && (
            <div
              className="flex flex-col gap-1 rounded-md border border-input p-3"
              role="status"
              data-testid="inventory-import-gate-notice"
            >
              <Typography as="p" className="text-sm font-medium">
                {publishNotice.title}
              </Typography>
              <Typography as="p" className="text-sm text-muted-foreground">
                {publishNotice.body}
              </Typography>
              {publishNotice.keptLive && (
                <div className="flex flex-col gap-1" data-testid="inventory-import-kept-live">
                  <Typography as="p" className="text-sm font-medium">
                    {publishNotice.keptLive.total === 1
                      ? ui('1ListingIsLive')
                      : ui('totalListingsAreLive', { total: String(publishNotice.keptLive.total) })}
                    : {publishNotice.keptLive.line}
                  </Typography>
                  <ul className="list-inside list-disc text-sm text-muted-foreground">
                    {publishNotice.keptLive.titles.map((title) => (
                      <li key={title}>{title}</li>
                    ))}
                    {publishNotice.keptLive.total > publishNotice.keptLive.titles.length && (
                      <li>
                        {ui('and')} {publishNotice.keptLive.total - publishNotice.keptLive.titles.length} {ui('more')}
                      </li>
                    )}
                  </ul>
                </div>
              )}
            </div>
          )}
          {publishDisabledReason && (
            <Typography
              as="p"
              className="text-sm text-muted-foreground"
              role="status"
              data-testid="inventory-import-publish-hint"
            >
              {publishDisabledReason}
            </Typography>
          )}
          <Button
            className="rounded-full"
            disabled={busy || publishDisabledReason !== undefined || counts.create + counts.update + counts.end === 0}
            onClick={onPublish}
          >
            {ui('publish')}
          </Button>
        </>
      )}
      {scene === 'progress' && (
        <div className="flex flex-col gap-1">
          <Typography as="p" className="text-sm text-muted-foreground" data-testid="inventory-import-progress">
            {progressPhase === 'photos' ? ui('loadingPhotos') : ui('savingYourListings')} {progress?.done ?? 0}{' '}
            {ui('of')} {progress?.total ?? 0}
            {progressPhase === 'listings' && rowsAreVariants && progress?.total === listingCount
              ? ui('variantrowsVariants', { variantRows: String(variantRows) })
              : ''}
            {progressPhase === 'photos' && batchInfo
              ? ui('batchBatchOfBatches', { batch: String(batchInfo.batch), batches: String(batchInfo.batches) })
              : ''}
            .
          </Typography>
          {progressPhase === 'photos' && waitSeconds !== null && (
            <Typography
              as="p"
              className="text-sm text-muted-foreground"
              role="status"
              data-testid="inventory-import-photo-wait"
            >
              {ui('waiting')} {waitSeconds} {ui('sForThePhotoServiceToAllowMore')}
            </Typography>
          )}
        </div>
      )}
      {scene === 'result' && (
        <>
          <Typography as="p" className="text-sm text-muted-foreground">
            {message ?? ui('importFinished')}
          </Typography>
          <Button className="rounded-full" onClick={onDownloadResult}>
            {ui('downloadResult')}
          </Button>
        </>
      )}
      {scene === 'parse-fail' && (
        <Typography as="p" className="text-sm text-muted-foreground" role="alert">
          {message ?? ui('thisFileCouldNotBePlannedNothingWas')}
        </Typography>
      )}
      {scene === 'limit' && (
        <Typography as="p" className="text-sm text-muted-foreground" role="alert">
          {message ?? ui('thisFileExceedsTheImportLimit')}
        </Typography>
      )}
      {scene === 'conflict' && (
        <>
          <Typography as="p" className="text-sm text-muted-foreground" role="status">
            {message ?? ui('thisListingChangedSinceThePlanConfirmOr')}
          </Typography>
          <div className="flex flex-wrap gap-2">
            <Button className="rounded-full" onClick={onConfirmConflict}>
              {ui('confirm')}
            </Button>
            <Button variant="secondary" className="rounded-full" onClick={onDiscardConflict}>
              {ui('discard')}
            </Button>
            <Button variant="ghost" className="rounded-full" onClick={onResume}>
              {ui('resumeUnfinished')}
            </Button>
          </div>
        </>
      )}
      {scene === 'mixed' && (
        <>
          <Typography as="p" className="text-sm text-muted-foreground" role="status">
            {message ?? ui('someListingsSyncedSomeDidNotResumePublishes')}
          </Typography>
          <div className="flex flex-wrap gap-2">
            <Button className="rounded-full" onClick={onResume}>
              {ui('resume')}
            </Button>
            <Button variant="secondary" className="rounded-full" onClick={onDownloadResult}>
              {ui('downloadResult')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
