'use client';

import { useRef, useState } from 'react';
import { ArrowLeft, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { MARKETPLACE_ROUTES } from '@/app/routes';
import { Button } from '@/atoms/Button/Button';
import { Container } from '@/atoms/Container/Container';
import { Heading } from '@/atoms/Heading/Heading';
import { Link } from '@/atoms/Link/Link';
import { Skeleton } from '@/atoms/Skeleton/Skeleton';
import { Typography } from '@/atoms/Typography/Typography';
import { useConnectorCatalog } from '@/hooks/useConnectorCatalog/useConnectorCatalog';
import { useConnectorCatalogImport } from '@/hooks/useConnectorCatalogImport/useConnectorCatalogImport';
import { useStoreConnections } from '@/hooks/useStoreConnections/useStoreConnections';
import { CONNECTOR_PROVIDER_LABELS } from '@/libs/commerce/connectors';
import { MarketplaceConnectorCatalogPicker } from '@/organisms/Marketplace/MarketplaceConnectorCatalogPicker';
import { MarketplaceConnectorImport } from '@/organisms/Marketplace/MarketplaceConnectorImport';
import { MarketplaceContentLayout } from '@/organisms/Marketplace/MarketplaceContentLayout';
import { MarketplaceSectionNav } from '@/organisms/Marketplace/MarketplaceSectionNav';
import { MarketplaceSessionRequiredCard } from '@/organisms/Marketplace/MarketplaceSessionRequiredCard';
import { MarketplaceUnmappedListingsNotice } from '@/organisms/Marketplace/MarketplaceUnmappedListingsNotice';
import { useAuthStore } from '@/stores/auth/auth.store';

/** Settings, Store connections, one store: choose the products to also publish on Pubky. */
export function MarketplaceConnectorCatalog({ connectionId }: { connectionId: string }) {
  const ui = useTranslations('MarketplaceConnectorCatalog');
  const connections = useStoreConnections();
  const currentUserPubky = useAuthStore((state) => state.currentUserPubky);
  const connection = connections.connections.find((entry) => entry.id === connectionId) ?? null;
  const catalog = useConnectorCatalog(connection);
  const importFlow = useConnectorCatalogImport(connection);
  const [view, setView] = useState<'pick' | 'import'>('pick');
  const importRunRef = useRef(0);

  const openImport = async () => {
    const runId = importRunRef.current + 1;
    importRunRef.current = runId;
    setView('import');
    const opened = await importFlow.start();
    if (!opened && importRunRef.current === runId) setView('pick');
  };
  const cancelImport = () => {
    importRunRef.current += 1;
    importFlow.reset();
    setView('pick');
  };
  const backToProducts = () => {
    importRunRef.current += 1;
    importFlow.reset();
    setView('pick');
    void catalog.reload();
  };

  return (
    <MarketplaceContentLayout disableMainContentOverflow className="pb-28">
      <Container overrideDefaults className="flex w-full flex-col gap-6">
        <MarketplaceSectionNav />
        <Link
          href={MARKETPLACE_ROUTES.SETTINGS_STORE_CONNECTIONS}
          overrideDefaults
          className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          {ui('storeConnections')}
        </Link>
        <div>
          <Heading level={1} size="xl" className="text-4xl sm:text-6xl">
            {ui('storeProducts')}
          </Heading>
          <Typography as="p" className="mt-2 text-muted-foreground">
            {connection
              ? ui('chooseWhichProductsOfDomainValue2ToAlso', {
                  domain: String(connection.domain),
                  value2: String(CONNECTOR_PROVIDER_LABELS[connection.provider]),
                })
              : ui('chooseWhichProductsOfYourStoreToAlso')}
          </Typography>
        </div>
        {connections.isLoading ? (
          <Skeleton className="h-48 w-full" />
        ) : connections.needsSession || catalog.needsSession || importFlow.needsSession ? (
          <MarketplaceSessionRequiredCard
            intent="sell"
            onConnected={async () => {
              importFlow.reset();
              await connections.refresh();
              await catalog.reload();
            }}
          />
        ) : !connection ? (
          <div role="alert" className="rounded-md border border-destructive/40 p-4 text-sm">
            {connections.error ?? ui('thisStoreConnectionWasNotFoundGoBack')}
          </div>
        ) : catalog.error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 p-4 text-sm"
          >
            <span>{catalog.error}</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="rounded-full"
              onClick={() => void catalog.reload()}
            >
              {ui('tryAgain')}
            </Button>
          </div>
        ) : view === 'import' ? (
          <>
            {connections.unmapped && (
              <MarketplaceUnmappedListingsNotice
                notice={connections.unmapped}
                sellerPubky={currentUserPubky}
                onDismiss={connections.dismissUnmapped}
              />
            )}
            <MarketplaceConnectorImport
              flow={importFlow}
              connection={connection}
              onBack={backToProducts}
              onCancel={cancelImport}
              onVariantMode={(mode) => connections.setVariantMode(connection, mode)}
              variantModeBusy={connections.workingId === connection.id}
            />
          </>
        ) : (
          <>
            {importFlow.message && (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 p-4 text-sm"
                data-testid="connector-import-message"
              >
                {importFlow.message}
              </div>
            )}
            <MarketplaceConnectorCatalogPicker
              catalog={catalog}
              actions={
                <>
                  <Button
                    type="button"
                    size="sm"
                    className="rounded-full"
                    disabled={catalog.dirty || catalog.saved.size === 0 || catalog.isLoadingMore}
                    onClick={() => void openImport()}
                  >
                    <Upload className="size-4" aria-hidden="true" />
                    {ui('publishChosenProducts')}
                  </Button>
                  {catalog.isLoadingMore && (
                    <span className="text-xs text-muted-foreground" data-testid="connector-import-loading-first">
                      {ui('publishingOpensWhenAllYourProductsAreShown')}
                    </span>
                  )}
                  {catalog.dirty && (
                    <span className="text-xs text-muted-foreground" data-testid="connector-import-save-first">
                      {ui('saveYourChoiceToPublishIt')}
                    </span>
                  )}
                  {!catalog.isLoadingMore && !catalog.dirty && catalog.saved.size === 0 && (
                    <span className="text-xs text-muted-foreground" data-testid="connector-import-choose-first">
                      {ui('chooseAndSaveProductsToPublish')}
                    </span>
                  )}
                </>
              }
            />
          </>
        )}
      </Container>
    </MarketplaceContentLayout>
  );
}
