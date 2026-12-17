'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { SelectedProductsProgress } from '@/application/connectors/connectors';
import { CommerceController } from '@/controllers/commerce/commerce';
import { ConnectorsController } from '@/controllers/connectors/connectors';
import { useMarketplaceInventoryImport } from '@/hooks/useMarketplaceInventoryImport/useMarketplaceInventoryImport';
import {
  IMPORT_CURRENCY_OPTIONS,
  IMPORT_SETTINGS_FIELDS,
  type ImportSettingsFormData,
  shippingFormValues,
  toImportSettings,
} from '@/hooks/useMarketplaceInventoryImport/useMarketplaceInventoryImport.types';
import { readShippingProfilesNow } from '@/hooks/useMarketplaceShippingProfiles/useMarketplaceShippingProfiles';
import {
  type ConnectorCatalogProduct,
  type ConnectorConnection,
  connectorErrorMessage,
  type VariantMode,
} from '@/libs/commerce/connectors';
import { markShopBuiltImportFile } from '@/libs/commerce/shop-built-import-file';
import { isAppError } from '@/libs/error/error';
import { TimeoutErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory } from '@/libs/error/error.types';
import { isMarketplaceSessionRequiredError } from '@/libs/error/error.utils';
import { toast } from '@/molecules/Toaster/toast';
import {
  type ConnectorImportLink,
  connectorMappingsFor,
  connectorStoreCurrency,
  mapConnectorCatalog,
} from '@/pipes/commerce/connector-catalog-rows';
import { type ImportLossReport, lossReportToCsv, summarizeLossReport } from '@/pipes/commerce/import-loss-report';
import { useAuthStore } from '@/stores/auth/auth.store';
import { useCommerceStore } from '@/stores/commerce/commerce.store';

export type ConnectorImportStage = 'idle' | 'loading' | 'settings' | 'review' | 'blocked';

export type ConnectorLinkState =
  | { status: 'none' }
  | { status: 'linked'; products: number; skipped: number }
  | { status: 'failed'; message: string };

type ImportConnection = Pick<ConnectorConnection, 'id' | 'provider' | 'domain'> & { variantMode?: VariantMode };
type MarketplaceSession = ReturnType<typeof useCommerceStore.getState>['marketplaceSession'];

function hasActiveSellerSession(session: MarketplaceSession, sellerPubky: string | null): boolean {
  return Boolean(sellerPubky && session && session.pubky === sellerPubky);
}

function isTimeoutError(error: unknown): boolean {
  if (!isAppError(error)) return false;
  if (error.category === ErrorCategory.Timeout && error.code === TimeoutErrorCode.REQUEST_TIMEOUT) return true;
  return error.context?.statusCode === 504;
}

function download(content: string, type: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Publishes the products the seller chose in a connected store through the
 * Studio's own import: the chosen products become the same canonical rows the
 * CSV presets make, then go through plan, dry-run, publish with
 * `useMarketplaceInventoryImport` unchanged (its photo step, publish gates and
 * result file included). After a publish the listings are linked to the store
 * variants, which is what lets the store's stock reach Pubky and Pubky's orders
 * reach the store.
 */
export function useConnectorCatalogImport(connection: ImportConnection | null) {
  const refusalText = useTranslations('ConnectorRefusals');
  const errorText = useTranslations('StoreConnectionErrors');
  const syncText = useTranslations('StoreSync');
  const ui = useTranslations('useConnectorCatalogImport');
  const sellerPubky = useAuthStore((state) => state.currentUserPubky) ?? null;
  const marketplaceSession = useCommerceStore((state) => state.marketplaceSession);
  const importer = useMarketplaceInventoryImport(sellerPubky);
  const [stage, setStage] = useState<ConnectorImportStage>('idle');
  const [products, setProducts] = useState<readonly ConnectorCatalogProduct[]>([]);
  const [report, setReport] = useState<ImportLossReport | undefined>();
  const [links, setLinks] = useState<readonly ConnectorImportLink[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [linkState, setLinkState] = useState<ConnectorLinkState>({ status: 'none' });
  const [planning, setPlanning] = useState(false);
  const [nothingToImport, setNothingToImport] = useState(false);
  const [progress, setProgress] = useState<SelectedProductsProgress | null>(null);
  const [needsSession, setNeedsSession] = useState(false);
  const run = useRef<{ id: number; controller: AbortController | null }>({ id: 0, controller: null });

  const beginRun = () => {
    run.current.controller?.abort();
    const controller = new AbortController();
    const id = run.current.id + 1;
    run.current = { id, controller };
    return { signal: controller.signal, isCurrent: () => run.current.id === id };
  };

  const cancelRun = () => {
    run.current.controller?.abort();
    run.current = { id: run.current.id + 1, controller: null };
  };

  useEffect(
    () => () => {
      run.current.controller?.abort();
      run.current = { id: run.current.id + 1, controller: null };
    },
    [],
  );

  useEffect(() => {
    if (hasActiveSellerSession(marketplaceSession, sellerPubky)) {
      setNeedsSession(false);
    }
  }, [marketplaceSession, sellerPubky]);

  const form = importer.form;
  const currency = connectorStoreCurrency(products);
  const untrackedVariants = products.reduce(
    (total, product) =>
      total +
      product.variants.filter((variant) => variant.madeToOrder !== true && typeof variant.stock !== 'number').length,
    0,
  );
  const variantCount = products.reduce((total, product) => total + product.variants.length, 0);
  const madeToOrderVariants = products.reduce(
    (total, product) => total + product.variants.filter((variant) => variant.madeToOrder === true).length,
    0,
  );

  const prefillFromShop = async (storeCurrency: string, isCurrent: () => boolean) => {
    if (!sellerPubky) return;
    try {
      const defaults = await CommerceController.inventoryImportDefaults(sellerPubky);
      if (!isCurrent()) return;
      if (defaults.countryCode) form.setValue(IMPORT_SETTINGS_FIELDS.COUNTRY_CODE, defaults.countryCode);
      if (defaults.shipping && (defaults.shipping.mode === 'free' || defaults.currency === storeCurrency)) {
        const values = shippingFormValues(defaults.shipping, storeCurrency);
        form.setValue(IMPORT_SETTINGS_FIELDS.SHIPPING_MODE, values.shippingMode);
        form.setValue(IMPORT_SETTINGS_FIELDS.SHIPPING_PRICE, values.shippingPrice);
        form.setValue(IMPORT_SETTINGS_FIELDS.SHIPPING_MIN_DAYS, values.shippingMinDays);
        form.setValue(IMPORT_SETTINGS_FIELDS.SHIPPING_MAX_DAYS, values.shippingMaxDays);
      }
    } catch {
      // Nothing to prefill: the settings ask for both.
    }
  };

  /** Reads the chosen products and opens the settings. */
  const start = async (): Promise<boolean> => {
    if (!sellerPubky) {
      cancelRun();
      setProgress(null);
      setNeedsSession(true);
      setMessage(ui('signInRequired'));
      setStage('idle');
      return false;
    }
    if (!connection) {
      cancelRun();
      setProgress(null);
      setNeedsSession(false);
      setMessage(errorText('chosenProducts'));
      setStage('idle');
      return false;
    }
    const { signal, isCurrent } = beginRun();
    const startedSession = useCommerceStore.getState().marketplaceSession;
    setNeedsSession(false);
    setStage('loading');
    setProgress({ page: 1, found: 0 });
    setMessage(null);
    setLinkState({ status: 'none' });
    setNothingToImport(false);
    try {
      const selected = await ConnectorsController.fetchSelectedProducts(connection.id, {
        signal,
        onProgress: (next) => {
          if (isCurrent()) setProgress(next);
        },
      });
      if (!isCurrent()) return false;
      if (selected.length === 0) {
        setProgress(null);
        setMessage(ui('noSelection'));
        setStage('idle');
        return false;
      }
      const storeCurrency = connectorStoreCurrency(selected);
      if (!storeCurrency || !IMPORT_CURRENCY_OPTIONS.includes(storeCurrency)) {
        setProgress(null);
        setMessage(storeCurrency ? ui('unsupportedCurrency', { currency: storeCurrency }) : ui('missingCurrency'));
        setStage('blocked');
        return false;
      }
      importer.reset();
      form.setValue(IMPORT_SETTINGS_FIELDS.CURRENCY, storeCurrency as ImportSettingsFormData['currency']);
      await prefillFromShop(storeCurrency, isCurrent);
      if (!isCurrent()) return false;
      setProgress(null);
      setProducts(selected);
      setStage('settings');
      return true;
    } catch (error) {
      if (!isCurrent() || signal.aborted) return false;
      setProgress(null);
      if (isMarketplaceSessionRequiredError(error)) {
        const currentSession = useCommerceStore.getState().marketplaceSession;
        const supersededByActiveSession =
          currentSession !== startedSession && hasActiveSellerSession(currentSession, sellerPubky);
        setNeedsSession(!supersededByActiveSession);
        setStage('idle');
        return false;
      }
      setMessage(
        isTimeoutError(error)
          ? errorText('chosenProductsTimeout')
          : connectorErrorMessage(error, errorText('chosenProducts'), refusalText),
      );
      setStage('idle');
      return false;
    }
  };

  /** Maps the products with the settings now in the form and plans them; the dry run follows. */
  const review = async (): Promise<boolean> => {
    if (!connection || !sellerPubky) return false;
    if (!(await form.trigger())) return false;
    const values = form.getValues();
    const settings = toImportSettings(
      values,
      values.shippingMode === 'profile' ? await readShippingProfilesNow(sellerPubky) : [],
    );
    if (values.shippingMode === 'profile' && settings.shipping?.mode !== 'profile') {
      setMessage(ui('profileUnusable'));
      return false;
    }
    setMessage(null);
    const mapped = mapConnectorCatalog({
      products,
      provider: connection.provider,
      sellerPubky,
      settings,
      variantMode: connection.variantMode ?? 'native',
    });
    setReport(mapped.report);
    setLinks(mapped.links);
    setNothingToImport(mapped.rows.length === 0);
    setStage('review');
    if (mapped.rows.length === 0) return false;
    setPlanning(true);
    try {
      const file = markShopBuiltImportFile(
        new File([JSON.stringify(mapped.rows)], `${connection.domain}.json`, { type: 'application/json' }),
      );
      await importer.planFile(file);
      return true;
    } finally {
      setPlanning(false);
    }
  };

  const chooseFreeShipping = async (): Promise<boolean> => {
    form.setValue(IMPORT_SETTINGS_FIELDS.SHIPPING_MODE, 'free', { shouldDirty: true, shouldValidate: true });
    return review();
  };

  const changeSettings = () => setStage('settings');

  /** Links the listings that were published to the store variants they came from. */
  const link = async (): Promise<boolean> => {
    if (!connection || links.length === 0) return false;
    const additions = connectorMappingsFor(links);
    try {
      const { skippedListingIds } = await ConnectorsController.commitMappings(connection.id, additions);
      const skipped = new Set(skippedListingIds);
      const linkedProducts = new Set(
        links.filter((entry) => !skipped.has(entry.listingId)).map((entry) => entry.providerProductId),
      );
      setLinkState({ status: 'linked', products: linkedProducts.size, skipped: skipped.size });
      return true;
    } catch (error) {
      const failure = connectorErrorMessage(error, syncText('retryLater'), refusalText);
      setLinkState({ status: 'failed', message: failure });
      toast({ variant: 'error', title: ui('couldNotLinkToYourStore'), description: failure });
      return false;
    }
  };

  // A publish or resume that stops part-way has still synced some listings; they get linked either way.
  const publish = async () => {
    try {
      await importer.publish();
    } finally {
      await link();
    }
  };

  const resume = async () => {
    try {
      await importer.resume();
    } finally {
      await link();
    }
  };

  const downloadReport = () => {
    if (report) download(lossReportToCsv(report), 'text/csv', 'store-import-loss-report.csv');
  };

  return {
    stage,
    message,
    progress,
    needsSession,
    planning,
    nothingToImport,
    productCount: products.length,
    variantCount,
    currency,
    untrackedVariants,
    madeToOrderVariants,
    linkState,
    importer: {
      ...importer,
      busy: importer.busy || planning,
      lossSummary: report ? summarizeLossReport(report) : undefined,
      downloadLossReport: downloadReport,
    },
    form,
    start,
    review,
    chooseFreeShipping,
    changeSettings,
    publish,
    resume,
    link,
    reset: () => {
      cancelRun();
      importer.reset();
      setStage('idle');
      setProgress(null);
      setNeedsSession(false);
      setMessage(null);
      setLinkState({ status: 'none' });
    },
  };
}
