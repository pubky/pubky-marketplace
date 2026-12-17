import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceController } from '@/controllers/commerce/commerce';
import { ConnectorsController } from '@/controllers/connectors/connectors';
import { type ConnectorCatalogProduct, connectorCatalogProductSchema } from '@/libs/commerce/connectors';
import { isShopBuiltImportFile } from '@/libs/commerce/shop-built-import-file';
import { AuthErrorCode, TimeoutErrorCode } from '@/libs/error/error.codes';
import { Err } from '@/libs/error/error.factories';
import { ErrorService } from '@/libs/error/error.types';
import { toast } from '@/molecules/Toaster/toast';
import { useCommerceStore } from '@/stores/commerce/commerce.store';
import { connectorRefusal } from '@/test-utils/connector-errors';
import { useConnectorCatalogImport } from './useConnectorCatalogImport';

const authState = vi.hoisted(() => ({ currentUserPubky: 'y'.repeat(52) as string | null }));

const importerFns = vi.hoisted(() => ({
  planFile: vi.fn(async (_file: File) => {}),
  publish: vi.fn(async () => {}),
  resume: vi.fn(async () => {}),
  reset: vi.fn(),
  confirmConflict: vi.fn(),
  discardConflict: vi.fn(),
  downloadResult: vi.fn(),
}));

vi.mock('@/hooks/useMarketplaceInventoryImport/useMarketplaceInventoryImport', async () => {
  const { zodResolver } = await import('@hookform/resolvers/zod');
  const { useForm } = await import('react-hook-form');
  const types = await import('@/hooks/useMarketplaceInventoryImport/useMarketplaceInventoryImport.types');
  return {
    useMarketplaceInventoryImport: () => {
      const form = useForm({
        resolver: zodResolver(types.importSettingsFormSchema),
        defaultValues: types.importSettingsFormDefaults,
        mode: 'onChange',
      });
      return {
        scene: 'upload',
        step: 1,
        busy: false,
        form,
        conditionOptions: types.IMPORT_CONDITION_OPTIONS,
        currencyOptions: types.IMPORT_CURRENCY_OPTIONS,
        ...importerFns,
      };
    },
  };
});

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: { inventoryImportDefaults: vi.fn(), listShippingProfiles: vi.fn() },
}));

vi.mock('@/controllers/connectors/connectors', () => ({
  ConnectorsController: { fetchSelectedProducts: vi.fn(), commitMappings: vi.fn() },
}));

vi.mock('@/molecules/Toaster/toast', () => ({ toast: vi.fn() }));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: (selector: (state: { currentUserPubky: string | null }) => unknown) => selector(authState),
}));

const CONNECTION = { id: 'c1', provider: 'woocommerce' as const, domain: 'dezentralshop.ch' };

function product(id: string, stock: number | null = 5, currency = 'USD'): ConnectorCatalogProduct {
  return connectorCatalogProductSchema.parse({
    providerProductId: id,
    title: `Product ${id}`,
    imageUrls: ['https://dezentralshop.ch/a.jpg'],
    variants: [
      { providerVariantId: `${id}1`, sku: `SKU-${id}`, price: { amountMinor: 2500, currency, exponent: 2 }, stock },
    ],
  });
}

type PlannedRow = {
  listingId: string;
  shippingOptions: unknown[];
  extraFields: Record<string, string>;
  variantQuantity: number;
};

async function planned(): Promise<PlannedRow[]> {
  const file = importerFns.planFile.mock.calls.at(-1)?.[0];
  return JSON.parse((await file?.text()) ?? '[]');
}

describe('useConnectorCatalogImport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.currentUserPubky = 'y'.repeat(52);
    useCommerceStore.setState({ marketplaceSession: null });
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([product('1'), product('2', null)]);
    vi.mocked(CommerceController.inventoryImportDefaults).mockResolvedValue({
      countryCode: 'CH',
      shipping: { mode: 'flat', priceMinor: 990, minDays: 2, maxDays: 5 },
      currency: 'USD',
    });
  });

  it('reads the chosen products and fills the settings from the shop', async () => {
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));

    await act(async () => {
      expect(await result.current.start()).toBe(true);
    });

    expect(result.current.stage).toBe('settings');
    expect(result.current.productCount).toBe(2);
    expect(result.current.currency).toBe('USD');
    expect(result.current.untrackedVariants).toBe(1);
    expect(result.current.form.getValues()).toMatchObject({
      currency: 'USD',
      countryCode: 'CH',
      shippingMode: 'flat',
      shippingPrice: '9.90',
      shippingMinDays: '2',
      shippingMaxDays: '5',
    });
  });

  it('leaves shipping and ships-from empty when the shop has neither', async () => {
    vi.mocked(CommerceController.inventoryImportDefaults).mockResolvedValue({
      countryCode: null,
      shipping: null,
      currency: null,
    });
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      await result.current.start();
    });

    expect(result.current.form.getValues('countryCode')).toBe('');
    expect(result.current.form.getValues('shippingMode')).toBe('');
  });

  it('will not review until shipping and ships-from are chosen, and plans nothing', async () => {
    vi.mocked(CommerceController.inventoryImportDefaults).mockResolvedValue({
      countryCode: null,
      shipping: null,
      currency: null,
    });
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      await result.current.start();
    });

    await act(async () => {
      expect(await result.current.review()).toBe(false);
    });

    expect(importerFns.planFile).not.toHaveBeenCalled();
    expect(result.current.stage).toBe('settings');
    expect(result.current.form.formState.errors).toBeDefined();
  });

  it('plans the chosen products as canonical rows with the chosen settings', async () => {
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      await result.current.start();
    });
    act(() => result.current.form.setValue('unmanagedStock', '3'));

    await act(async () => {
      expect(await result.current.review()).toBe(true);
    });

    const rows = await planned();
    expect(rows.map((row) => row.listingId)).toEqual(['woo-1', 'woo-2']);
    expect(rows.every((row) => row.shippingOptions.length === 1)).toBe(true);
    expect(rows.every((row) => row.extraFields.country_code === 'CH')).toBe(true);
    expect(rows[1]?.variantQuantity).toBe(3);
    expect(result.current.stage).toBe('review');
    expect(result.current.importer.lossSummary?.listingsImported).toBe(2);
    expect(importerFns.planFile.mock.calls.at(-1)?.[0]).toBeInstanceOf(File);
  });

  describe('shipping profile mode', () => {
    const profile = (overrides: Record<string, unknown> = {}) => ({
      sha256: 'a'.repeat(64),
      record: {
        profileId: 'worldwide',
        name: 'Worldwide',
        currency: 'USD',
        exponent: 2,
        excludedCountries: [],
        zones: [
          {
            zoneId: 'row',
            name: 'Rest of world',
            countries: [],
            restOfWorld: true,
            rates: [
              {
                pricing: 'flat',
                rateId: 'int',
                label: 'International',
                amountMinor: 1500,
                estimatedMinDays: 9,
                estimatedMaxDays: 20,
              },
            ],
          },
        ],
        ...overrides,
      },
    });

    async function chooseProfile() {
      const hook = renderHook(() => useConnectorCatalogImport(CONNECTION));
      await act(async () => {
        await hook.result.current.start();
      });
      act(() => {
        hook.result.current.form.setValue('shippingMode', 'profile');
        hook.result.current.form.setValue('shippingProfileId', 'worldwide');
      });
      return hook;
    }

    it('plans the rows under the chosen profile, in a file only the Shop could have built', async () => {
      vi.mocked(CommerceController.listShippingProfiles).mockResolvedValue({
        profiles: [profile()],
        unreadable: [],
      } as never);
      const { result } = await chooseProfile();

      await act(async () => {
        expect(await result.current.review()).toBe(true);
      });

      const rows = await planned();
      expect(rows.every((row) => row.extraFields.shipping_profile_id === 'worldwide')).toBe(true);
      expect(isShopBuiltImportFile(importerFns.planFile.mock.calls.at(-1)?.[0] as File)).toBe(true);
    });

    it.each([
      ['the read fails', () => Promise.reject(new Error('offline'))],
      ['the profile is gone', () => Promise.resolve({ profiles: [], unreadable: [] })],
      [
        'the profile prices in another currency',
        () => Promise.resolve({ profiles: [profile({ currency: 'EUR' })], unreadable: [] }),
      ],
    ])('stays on settings and plans nothing when %s', async (_name, read) => {
      vi.mocked(CommerceController.listShippingProfiles).mockImplementation(read as never);
      const { result } = await chooseProfile();

      await act(async () => {
        expect(await result.current.review()).toBe(false);
      });

      expect(importerFns.planFile).not.toHaveBeenCalled();
      expect(result.current.stage).toBe('settings');
      expect(result.current.message).toMatch(/shipping profile could not be read/);
    });
  });

  it('plans one listing per store variant when the connection is set to one listing per variant', async () => {
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([
      connectorCatalogProductSchema.parse({
        providerProductId: '7',
        title: 'Socks',
        variants: [
          {
            providerVariantId: '71',
            optionValues: [{ name: 'Size', value: 'S' }],
            price: { amountMinor: 2500, currency: 'USD', exponent: 2 },
            stock: 3,
          },
          {
            providerVariantId: '72',
            optionValues: [{ name: 'Size', value: 'M' }],
            price: { amountMinor: 2500, currency: 'USD', exponent: 2 },
            stock: 2,
          },
        ],
      }),
    ]);
    const { result } = renderHook(() => useConnectorCatalogImport({ ...CONNECTION, variantMode: 'split' }));
    await act(async () => {
      await result.current.start();
    });
    await act(async () => {
      await result.current.review();
    });

    const rows = await planned();
    expect(rows.map((row) => row.listingId)).toEqual(['woo-7-71', 'woo-7-72']);

    vi.mocked(ConnectorsController.commitMappings).mockResolvedValue({ mappings: [], skippedListingIds: [] });
    await act(async () => {
      await result.current.publish();
    });
    expect(ConnectorsController.commitMappings).toHaveBeenCalledWith('c1', [
      { listingId: 'woo-7-71', variantId: 'v71', providerProductId: '7', providerVariantId: '71' },
      { listingId: 'woo-7-72', variantId: 'v72', providerProductId: '7', providerVariantId: '72' },
    ]);
  });

  it('keeps one listing per product when the connection is not split', async () => {
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([
      connectorCatalogProductSchema.parse({
        providerProductId: '7',
        title: 'Socks',
        variants: [
          { providerVariantId: '71', price: { amountMinor: 2500, currency: 'USD', exponent: 2 }, stock: 3 },
          { providerVariantId: '72', price: { amountMinor: 2500, currency: 'USD', exponent: 2 }, stock: 2 },
        ],
      }),
    ]);
    const { result } = renderHook(() => useConnectorCatalogImport({ ...CONNECTION, variantMode: 'native' }));
    await act(async () => {
      await result.current.start();
    });
    await act(async () => {
      await result.current.review();
    });
    expect(new Set((await planned()).map((row) => row.listingId))).toEqual(new Set(['woo-7']));
  });

  it('uses free shipping in one click', async () => {
    vi.mocked(CommerceController.inventoryImportDefaults).mockResolvedValue({
      countryCode: 'CH',
      shipping: null,
      currency: null,
    });
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.form.getValues('shippingMode')).toBe('');

    await act(async () => {
      expect(await result.current.chooseFreeShipping()).toBe(true);
    });

    const rows = await planned();
    expect(rows[0]?.shippingOptions).toEqual([
      { id: 'standard', pricing: 'free', label: 'Free shipping', estimatedMinDays: 3, estimatedMaxDays: 10 },
    ]);
  });

  it('says nothing could be imported instead of planning an empty file', async () => {
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([
      connectorCatalogProductSchema.parse({
        providerProductId: '1',
        title: 'Free sample',
        variants: [{ providerVariantId: '11', price: { amountMinor: 0, currency: 'USD', exponent: 2 }, stock: 1 }],
      }),
    ]);
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      await result.current.start();
    });

    await act(async () => {
      expect(await result.current.review()).toBe(false);
    });

    expect(result.current.stage).toBe('review');
    expect(result.current.nothingToImport).toBe(true);
    expect(importerFns.planFile).not.toHaveBeenCalled();
    expect(result.current.importer.lossSummary?.groups[0]?.code).toBe('price_zero');
  });

  it('blocks a selection that has no priced variant at all', async () => {
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([
      connectorCatalogProductSchema.parse({ providerProductId: '3', title: 'Empty', variants: [] }),
    ]);
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });
    expect(result.current.stage).toBe('blocked');
  });

  it('asks for a choice first when nothing is selected', async () => {
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([]);
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });
    expect(result.current.stage).toBe('idle');
    expect(result.current.message).toBe('Choose at least one product and save your choice first.');
  });

  it('refuses a store currency Pubky listings do not support', async () => {
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockResolvedValue([product('1', 5, 'SEK')]);
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });
    expect(result.current.stage).toBe('blocked');
    expect(result.current.message).toContain('SEK');
  });

  it('says the store could not be read', async () => {
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockRejectedValue(connectorRefusal('credentials_rejected'));
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });
    expect(result.current.message).toBe('The store did not accept those keys. Check them and try again.');
  });

  it('tracks live page progress while reading chosen products and clears it once loaded', async () => {
    let finish: (value: ConnectorCatalogProduct[]) => void = () => {};
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockImplementation((_id, options) => {
      options?.onProgress?.({ page: 2, found: 3 });
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));

    let pending: Promise<boolean> | undefined;
    act(() => {
      pending = result.current.start();
    });
    expect(result.current.stage).toBe('loading');
    expect(result.current.progress).toEqual({ page: 2, found: 3 });

    await act(async () => {
      finish([product('1')]);
      expect(await pending).toBe(true);
    });
    expect(result.current.stage).toBe('settings');
    expect(result.current.progress).toBeNull();
  });

  it('shows a timeout message when reading chosen products times out or returns 504', async () => {
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockRejectedValueOnce(
      Err.timeout(TimeoutErrorCode.REQUEST_TIMEOUT, 'Request timed out', {
        service: ErrorService.Marketplace,
        operation: 'selectedProducts',
      }),
    );
    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });
    expect(result.current.stage).toBe('idle');
    expect(result.current.message).toBe(
      'Reading your chosen products from the store took too long. Check that the store is responding and try again.',
    );

    vi.mocked(ConnectorsController.fetchSelectedProducts).mockRejectedValueOnce(
      connectorRefusal('gateway_timeout', 504),
    );
    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });
    expect(result.current.message).toBe(
      'Reading your chosen products from the store took too long. Check that the store is responding and try again.',
    );
  });

  it('flags needsSession when the marketplace session is missing or expired instead of failing silently', async () => {
    authState.currentUserPubky = null;
    const { result, rerender } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });
    expect(result.current.needsSession).toBe(true);
    expect(result.current.message).toBe('Sign in before publishing your chosen products.');
    expect(ConnectorsController.fetchSelectedProducts).not.toHaveBeenCalled();

    authState.currentUserPubky = 'y'.repeat(52);
    rerender();
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockRejectedValueOnce(
      Err.auth(AuthErrorCode.SESSION_EXPIRED, 'Session expired', {
        service: ErrorService.Marketplace,
        operation: 'getConnectorCatalog',
        context: { statusCode: 401 },
      }),
    );
    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });
    expect(ConnectorsController.fetchSelectedProducts).toHaveBeenCalledTimes(1);
    expect(result.current.needsSession).toBe(true);
    expect(result.current.stage).toBe('idle');

    act(() => {
      useCommerceStore.setState({
        marketplaceSession: {
          pubky: 'y'.repeat(52),
          capabilities: '/pub/pubky.app/:rw',
          issuedAt: '2026-12-16T10:05:00.000Z',
          expiresAt: '2026-12-16T11:05:00.000Z',
        },
      });
    });
    expect(result.current.needsSession).toBe(false);
  });

  it('ignores a delayed 401 from a superseded session after the seller has already recovered a new session', async () => {
    const seller = 'y'.repeat(52);
    const sessionA = {
      pubky: seller,
      capabilities: '/pub/pubky.app/:rw',
      issuedAt: '2026-12-16T10:00:00.000Z',
      expiresAt: '2026-12-16T11:00:00.000Z',
    };
    const sessionB = {
      pubky: seller,
      capabilities: '/pub/pubky.app/:rw',
      issuedAt: '2026-12-16T10:05:00.000Z',
      expiresAt: '2026-12-16T12:00:00.000Z',
    };
    useCommerceStore.setState({ marketplaceSession: sessionA });

    let rejectSessionARead: (error: unknown) => void = () => {};
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSessionARead = reject;
        }),
    );

    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    let pending: Promise<boolean> | undefined;
    act(() => {
      pending = result.current.start();
    });
    expect(result.current.stage).toBe('loading');

    act(() => {
      useCommerceStore.setState({ marketplaceSession: sessionB });
    });

    await act(async () => {
      rejectSessionARead(
        Err.auth(AuthErrorCode.SESSION_EXPIRED, 'Session expired', {
          service: ErrorService.Marketplace,
          operation: 'getConnectorCatalog',
          context: { statusCode: 401 },
        }),
      );
      expect(await pending).toBe(false);
    });

    expect(result.current.needsSession).toBe(false);
    expect(result.current.stage).toBe('idle');
  });

  it('surfaces an error instead of returning silently when the connection is missing', async () => {
    const { result } = renderHook(() => useConnectorCatalogImport(null));
    await act(async () => {
      expect(await result.current.start()).toBe(false);
    });
    expect(result.current.message).toBe(
      'The chosen products could not be read from your store. Check the connection and try again.',
    );
  });

  it('aborts an in-flight selected-products read on reset and on unmount without surfacing a stale error', async () => {
    const signals: AbortSignal[] = [];
    vi.mocked(ConnectorsController.fetchSelectedProducts).mockImplementation((_id, options) => {
      if (options?.signal) signals.push(options.signal);
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });

    const { result, unmount } = renderHook(() => useConnectorCatalogImport(CONNECTION));
    let first: Promise<boolean> | undefined;
    act(() => {
      first = result.current.start();
    });
    expect(signals[0]?.aborted).toBe(false);

    await act(async () => {
      result.current.reset();
      expect(await first).toBe(false);
    });
    expect(signals[0]?.aborted).toBe(true);
    expect(result.current.stage).toBe('idle');
    expect(result.current.message).toBeNull();

    act(() => {
      void result.current.start();
    });
    expect(signals[1]?.aborted).toBe(false);
    unmount();
    expect(signals[1]?.aborted).toBe(true);
  });

  it('ignores stale inventory defaults from a cancelled run so they cannot overwrite a newer settings form', async () => {
    type Defaults = Awaited<ReturnType<typeof CommerceController.inventoryImportDefaults>>;
    let resolveStaleDefaults: (value: Defaults) => void = () => {};
    vi.mocked(CommerceController.inventoryImportDefaults)
      .mockImplementationOnce(
        () =>
          new Promise<Defaults>((resolve) => {
            resolveStaleDefaults = resolve;
          }),
      )
      .mockResolvedValueOnce({
        countryCode: 'CH',
        shipping: { mode: 'free', minDays: 3, maxDays: 7 },
        currency: 'USD',
      });

    const { result } = renderHook(() => useConnectorCatalogImport(CONNECTION));

    let firstRun: Promise<boolean> | undefined;
    await act(async () => {
      firstRun = result.current.start();
      await Promise.resolve();
    });

    await act(async () => {
      result.current.reset();
      expect(await result.current.start()).toBe(true);
    });
    expect(result.current.stage).toBe('settings');
    expect(result.current.form.getValues()).toMatchObject({
      countryCode: 'CH',
      shippingMode: 'free',
      shippingMinDays: '3',
      shippingMaxDays: '7',
    });

    await act(async () => {
      resolveStaleDefaults({
        countryCode: 'DE',
        shipping: { mode: 'flat', priceMinor: 1500, minDays: 1, maxDays: 2 },
        currency: 'USD',
      });
      expect(await firstRun).toBe(false);
    });

    expect(result.current.stage).toBe('settings');
    expect(result.current.form.getValues()).toMatchObject({
      countryCode: 'CH',
      shippingMode: 'free',
      shippingMinDays: '3',
      shippingMaxDays: '7',
    });
  });

  describe('after publishing', () => {
    async function reviewed() {
      vi.mocked(ConnectorsController.commitMappings).mockResolvedValue({ mappings: [], skippedListingIds: [] });
      const hook = renderHook(() => useConnectorCatalogImport(CONNECTION));
      await act(async () => {
        await hook.result.current.start();
      });
      await act(async () => {
        await hook.result.current.review();
      });
      return hook;
    }

    it('links the published listings to their store variants', async () => {
      const { result } = await reviewed();

      await act(async () => {
        await result.current.publish();
      });

      expect(importerFns.publish).toHaveBeenCalledTimes(1);
      expect(ConnectorsController.commitMappings).toHaveBeenCalledWith('c1', [
        { listingId: 'woo-1', variantId: 'v11', providerProductId: '1', providerVariantId: '11', sku: 'SKU-1' },
        { listingId: 'woo-2', variantId: 'v21', providerProductId: '2', providerVariantId: '21', sku: 'SKU-2' },
      ]);
      expect(result.current.linkState).toEqual({ status: 'linked', products: 2, skipped: 0 });
    });

    it('still links the listings that were synced when the publish stops with an error', async () => {
      const { result } = await reviewed();
      importerFns.publish.mockRejectedValueOnce(new Error('publish stopped'));

      await act(async () => {
        await expect(result.current.publish()).rejects.toThrow('publish stopped');
      });

      expect(ConnectorsController.commitMappings).toHaveBeenCalledTimes(1);
      expect(result.current.linkState).toEqual({ status: 'linked', products: 2, skipped: 0 });
    });

    it('still links the listings that were synced when a resume stops with an error', async () => {
      const { result } = await reviewed();
      importerFns.resume.mockRejectedValueOnce(new Error('resume stopped'));

      await act(async () => {
        await expect(result.current.resume()).rejects.toThrow('resume stopped');
      });

      expect(ConnectorsController.commitMappings).toHaveBeenCalledTimes(1);
      expect(result.current.linkState).toEqual({ status: 'linked', products: 2, skipped: 0 });
    });

    it('links again after resume', async () => {
      const { result } = await reviewed();
      await act(async () => {
        await result.current.resume();
      });
      expect(importerFns.resume).toHaveBeenCalledTimes(1);
      expect(ConnectorsController.commitMappings).toHaveBeenCalledTimes(1);
    });

    it('counts the listings that were not published as not linked', async () => {
      const { result } = await reviewed();
      vi.mocked(ConnectorsController.commitMappings).mockResolvedValue({ mappings: [], skippedListingIds: ['woo-2'] });

      await act(async () => {
        await result.current.publish();
      });

      expect(result.current.linkState).toEqual({ status: 'linked', products: 1, skipped: 1 });
    });

    it('says the listings are published but not linked when the service refuses, and links again on request', async () => {
      const { result } = await reviewed();
      vi.mocked(ConnectorsController.commitMappings).mockRejectedValueOnce(
        connectorRefusal('provider_unavailable', 502),
      );

      await act(async () => {
        await result.current.publish();
      });
      expect(result.current.linkState.status).toBe('failed');
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'error', title: 'Could not link to your store' }),
      );

      await act(async () => {
        expect(await result.current.link()).toBe(true);
      });
      expect(result.current.linkState).toEqual({ status: 'linked', products: 2, skipped: 0 });
    });

    it('goes back to settings and can be reset', async () => {
      const { result } = await reviewed();
      act(() => result.current.changeSettings());
      expect(result.current.stage).toBe('settings');
      act(() => result.current.reset());
      expect(result.current.stage).toBe('idle');
      expect(importerFns.reset).toHaveBeenCalled();
    });
  });
});
