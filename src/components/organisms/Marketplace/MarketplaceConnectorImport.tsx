'use client';

import { CheckCircle2, LoaderCircle, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/atoms/Button/Button';
import { Card, CardContent } from '@/atoms/Card/Card';
import { Typography } from '@/atoms/Typography/Typography';
import type { useConnectorCatalogImport } from '@/hooks/useConnectorCatalogImport/useConnectorCatalogImport';
import type { ConnectorConnection, VariantMode } from '@/libs/commerce/connectors';
import { MarketplaceConnectorImportSettings } from './MarketplaceConnectorImportSettings';
import { MarketplaceInventoryImport } from './MarketplaceInventoryImport';
import { MarketplaceInventoryImportLossReport } from './MarketplaceInventoryImportLossReport';

type MarketplaceConnectorImportProps = {
  flow: ReturnType<typeof useConnectorCatalogImport>;
  connection: Pick<ConnectorConnection, 'provider' | 'domain'> & { variantMode?: ConnectorConnection['variantMode'] };
  /** Back to the product list. */
  onBack: () => void;
  /** Stops reading chosen products and returns to the product list without discarding what is already loaded. */
  onCancel?: () => void;
  /** Changes how the store's variants become listings; resolves true when the connection took the setting. */
  onVariantMode?: (mode: VariantMode) => Promise<boolean>;
  variantModeBusy?: boolean;
};

/**
 * Publishing the chosen store products: the settings every product needs, then
 * the Studio's own dry run, publish and result, then the link to the store.
 */
export function MarketplaceConnectorImport({
  flow,
  connection,
  onBack,
  onCancel,
  onVariantMode,
  variantModeBusy = false,
}: MarketplaceConnectorImportProps) {
  const ui = useTranslations('MarketplaceConnectorImport');
  const { importer, stage, linkState } = flow;

  if (stage === 'loading') {
    const progress = flow.progress;
    const loadingText =
      progress && progress.page > 1
        ? ui('readingYourChosenProductsPage', { page: progress.page, count: progress.found })
        : ui('readingYourChosenProductsFromTheStore');
    return (
      <Card className="rounded-md p-0" data-testid="connector-import-loading">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-6 text-sm text-muted-foreground">
          <div className="flex items-center gap-2" role="status" aria-live="polite">
            <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden="true" />
            <span>{loadingText}</span>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="rounded-full"
            onClick={onCancel ?? onBack}
            data-testid="connector-import-cancel"
          >
            {ui('cancel')}
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (stage === 'settings') {
    return (
      <MarketplaceConnectorImportSettings
        control={flow.form.control}
        provider={connection.provider}
        domain={connection.domain}
        currency={flow.currency ?? ''}
        productCount={flow.productCount}
        variantCount={flow.variantCount}
        untrackedVariants={flow.untrackedVariants}
        madeToOrderVariants={flow.madeToOrderVariants}
        conditionOptions={importer.conditionOptions}
        variantMode={connection.variantMode ?? 'native'}
        {...(onVariantMode ? { onVariantMode } : {})}
        variantModeBusy={variantModeBusy}
        busy={importer.busy}
        message={flow.message}
        onReview={() => void flow.review()}
        onChooseFreeShipping={() => void flow.chooseFreeShipping()}
        onBack={onBack}
      />
    );
  }

  if (stage === 'review') {
    return (
      <Card
        className="rounded-md p-0 shadow-lg"
        data-surface="store-import-review"
        data-testid="connector-import-review"
      >
        <CardContent className="grid gap-4 p-6">
          {flow.nothingToImport ? (
            <>
              <Typography as="p" className="text-sm" role="alert" data-testid="connector-import-nothing">
                {ui('noneOfTheChosenProductsCouldBeListed')}
              </Typography>
              {importer.lossSummary && (
                <MarketplaceInventoryImportLossReport
                  summary={importer.lossSummary}
                  onDownload={importer.downloadLossReport}
                />
              )}
            </>
          ) : (
            <MarketplaceInventoryImport
              step={importer.step}
              scene={importer.scene}
              fileName={ui('sourceProducts', { domain: connection.domain, count: flow.productCount })}
              {...(importer.message ? { message: importer.message } : {})}
              {...(importer.counts ? { counts: importer.counts } : {})}
              {...(importer.listingCount === undefined ? {} : { listingCount: importer.listingCount })}
              {...(importer.progress ? { progress: importer.progress } : {})}
              progressPhase={importer.progressPhase}
              {...(importer.batchInfo ? { batchInfo: importer.batchInfo } : {})}
              waitSeconds={importer.waitSeconds}
              {...(importer.photoPlan ? { photoPlan: importer.photoPlan } : {})}
              {...(importer.lossSummary ? { lossSummary: importer.lossSummary } : {})}
              {...(importer.publishNotice ? { publishNotice: importer.publishNotice } : {})}
              {...(importer.publishDisabledReason ? { publishDisabledReason: importer.publishDisabledReason } : {})}
              busy={importer.busy}
              onPublish={() => void flow.publish()}
              onResume={() => void flow.resume()}
              onConfirmConflict={() => void importer.confirmConflict()}
              onDiscardConflict={() => void importer.discardConflict()}
              onDownloadResult={() => void importer.downloadResult()}
              onDownloadLossReport={importer.downloadLossReport}
            />
          )}

          {linkState.status === 'linked' && (
            <div className="flex items-start gap-2 text-sm" role="status" data-testid="connector-import-linked">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden="true" />
              <Typography as="p">
                {ui('linkedProducts', { count: linkState.products })}
                {linkState.skipped > 0 && <> {ui('skippedListings', { count: linkState.skipped })}</>}
              </Typography>
            </div>
          )}
          {linkState.status === 'failed' && (
            <div className="grid gap-2 text-sm" role="alert" data-testid="connector-import-link-failed">
              <Typography as="p">
                {ui('theListingsArePublishedButTheyAreNot')} {linkState.message}
              </Typography>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="w-fit rounded-full"
                onClick={() => void flow.link()}
              >
                <RefreshCw className="size-4" aria-hidden="true" />
                {ui('linkAgain')}
              </Button>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" size="sm" className="rounded-full" onClick={flow.changeSettings}>
              {ui('changeSettings')}
            </Button>
            <Button type="button" variant="secondary" size="sm" className="rounded-full" onClick={onBack}>
              {ui('backToProducts')}
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  return null;
}
