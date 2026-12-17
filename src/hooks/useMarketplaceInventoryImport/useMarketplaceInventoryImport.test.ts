import { createElement, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import * as intl from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportLossReport } from '@/pipes/commerce/import-loss-report';
import type { WooStoreCatalog } from '@/pipes/commerce/import-woo-store';
import type { StoreApiProduct } from '@/pipes/import-store/import-store.product';
import { asOpaque } from '@/test-utils/type-assertions';
import brazilian from '../../../messages/pt-BR.json';
import portuguese from '../../../messages/pt-PT.json';
import { useMarketplaceInventoryImport } from './useMarketplaceInventoryImport';
import {
  IMPORT_CONDITION_OPTIONS,
  IMPORT_CURRENCY_OPTIONS,
  IMPORT_SETTINGS_FIELDS,
  importSettingsFormDefaults,
  importSettingsFormSchema,
  toImportSettings,
} from './useMarketplaceInventoryImport.types';

const mocks = vi.hoisted(() => ({
  findUnfinished: vi.fn(),
  markStarted: vi.fn(),
  discard: vi.fn(),
  plan: vi.fn(),
  storePlan: vi.fn(),
  fetchCatalog: vi.fn(),
  publish: vi.fn(),
  resume: vi.fn(),
  targets: vi.fn(),
  attach: vi.fn(),
  upload: vi.fn(),
  defaults: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    planInventoryImport: (...args: unknown[]) => mocks.plan(...args),
    planInventoryStoreImport: (...args: unknown[]) => mocks.storePlan(...args),
    publishInventoryImport: (...args: unknown[]) => mocks.publish(...args),
    resumeInventoryImport: (...args: unknown[]) => mocks.resume(...args),
    inventoryImportImageTargets: (...args: unknown[]) => mocks.targets(...args),
    inventoryImportKnownMedia: async () => new Map(),
    markInventoryImportStarted: (...args: unknown[]) => mocks.markStarted(...args),
    findUnfinishedInventoryImport: (...args: unknown[]) => mocks.findUnfinished(...args),
    discardInventoryImport: (...args: unknown[]) => mocks.discard(...args),
    attachInventoryImportImages: (...args: unknown[]) => mocks.attach(...args),
    inventoryImportDefaults: (...args: unknown[]) => mocks.defaults(...args),
    confirmInventoryImportConflict: vi.fn(),
    discardInventoryImportConflict: vi.fn(),
    inventoryImportResultCsv: vi.fn(),
    exportInventoryListingsCsv: vi.fn(),
    exportInventoryOrdersJson: vi.fn(),
  },
}));

vi.mock('@/controllers/import-store/import-store-catalog', () => ({
  ImportStoreCatalogController: { fetchCatalog: (...args: unknown[]) => mocks.fetchCatalog(...args) },
}));

vi.mock('@/hooks/useImportImageUpload/useImportImageUpload', () => ({
  uploadImportImages: (...args: unknown[]) => mocks.upload(...args),
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: (...args: unknown[]) => mocks.toast(...args),
}));

const REPORT: ImportLossReport = {
  format: 'woocommerce',
  listingsRead: 2,
  listingsImported: 1,
  listingsSkipped: 1,
  losses: [
    { code: 'unsupported_type', severity: 'skipped', source: 'Type', detail: 'Grouped', listing: 'Group', count: 1 },
  ],
};

function planned(extra: Record<string, unknown> = {}) {
  return {
    status: 'planned',
    manifestId: 'manifest_1',
    rowCount: 1,
    counts: { create: 1, update: 0, end: 0, unchanged: 0, conflict: 0 },
    format: 'woocommerce',
    lossReport: REPORT,
    publishGate: { reason: null, ships: true, pausing: 0, keptLive: [] },
    ...extra,
  };
}

const FILE = new File(['x'], 'products.csv', { type: 'text/csv' });

describe('import settings with a shipping profile', () => {
  const profile = (currency: string, exponent = 2) =>
    ({
      sha256: 'a'.repeat(64),
      record: {
        profileId: 'worldwide',
        name: 'Worldwide',
        currency,
        exponent,
        excludedCountries: [],
        zones: [
          {
            zoneId: 'us',
            name: 'United States',
            countries: ['US'],
            rates: [
              {
                pricing: 'flat',
                rateId: 'std',
                label: 'Standard',
                amountMinor: 899,
                estimatedMinDays: 4,
                estimatedMaxDays: 8,
              },
            ],
          },
        ],
      },
    }) as never;
  const chosen = { ...importSettingsFormDefaults, countryCode: 'US', shippingMode: 'profile' as const };

  it('asks for a profile before applying', () => {
    const result = importSettingsFormSchema.safeParse(chosen);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path[0])).toContain('shippingProfileId');
    expect(importSettingsFormSchema.safeParse({ ...chosen, shippingProfileId: 'worldwide' }).success).toBe(true);
  });

  it('ignores delivery days that profile mode hides, and still checks them for free and flat shipping', () => {
    const hidden = { ...chosen, shippingProfileId: 'worldwide', shippingMinDays: '9', shippingMaxDays: 'x' };
    expect(importSettingsFormSchema.safeParse(hidden).success).toBe(true);
    for (const shippingMode of ['free', 'flat'] as const) {
      const result = importSettingsFormSchema.safeParse({
        ...hidden,
        shippingMode,
        shippingPrice: '5',
      });
      expect(result.error?.issues.map((issue) => issue.path[0])).toEqual(['shippingMaxDays']);
    }
    const reversed = importSettingsFormSchema.safeParse({
      ...hidden,
      shippingMode: 'free',
      shippingMaxDays: '2',
    });
    expect(reversed.error?.issues[0]?.message).toBe('Maximum delivery must not be before the minimum.');
  });

  it('names the profile and derives the legacy option from it', () => {
    const settings = toImportSettings({ ...chosen, shippingProfileId: 'worldwide' }, [profile('USD')]);
    expect(settings.shipping).toMatchObject({
      mode: 'profile',
      profileId: 'worldwide',
      option: { pricing: 'flat', price: { amountMinor: 899, currency: 'USD' } },
    });
  });

  it('leaves shipping unchosen when the profile is unknown or priced in another currency', () => {
    expect(toImportSettings({ ...chosen, shippingProfileId: 'worldwide' }, []).shipping).toBeNull();
    expect(toImportSettings({ ...chosen, shippingProfileId: 'worldwide' }, [profile('EUR')]).shipping).toBeNull();
  });
});

describe('import settings form schema', () => {
  it('offers the currencies and conditions of the listing schema', () => {
    expect(IMPORT_CURRENCY_OPTIONS).toEqual(expect.arrayContaining(['USD', 'BTC']));
    expect(IMPORT_CONDITION_OPTIONS).toEqual(['new', 'like_new', 'excellent', 'good', 'fair', 'for_parts']);
  });

  it('starts with no shipping and no ships-from, and refuses to apply until both are chosen', () => {
    const result = importSettingsFormSchema.safeParse(importSettingsFormDefaults);
    expect(result.success).toBe(false);
    const fields = new Set(result.error?.issues.map((issue) => issue.path[0]));
    expect(fields).toEqual(new Set(['countryCode', 'shippingMode']));
    expect(toImportSettings(importSettingsFormDefaults)).toEqual({
      currency: 'USD',
      countryCode: null,
      condition: 'new',
      shipping: null,
      useCsvQuantities: false,
      unmanagedStock: 1,
    });
  });

  it('converts a completed form to importer settings', () => {
    const complete = { ...importSettingsFormDefaults, countryCode: 'ch', shippingMode: 'free' as const };
    expect(importSettingsFormSchema.safeParse(complete).success).toBe(true);
    expect(toImportSettings(complete)).toMatchObject({
      countryCode: 'CH',
      shipping: { mode: 'free', minDays: 3, maxDays: 10 },
    });
  });

  it('takes only a real ships-from country, and imports UK as GB', () => {
    const complete = { ...importSettingsFormDefaults, shippingMode: 'free' as const };
    for (const code of ['ZZ', 'XX', 'EU', 'USA']) {
      const result = importSettingsFormSchema.safeParse({ ...complete, countryCode: code });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe(
        `"${code}" is not a country code. Use a two-letter code like CH or US.`,
      );
      expect(toImportSettings({ ...complete, countryCode: code }).countryCode).toBeNull();
    }
    expect(importSettingsFormSchema.safeParse({ ...complete, countryCode: 'uk' }).success).toBe(true);
    expect(toImportSettings({ ...complete, countryCode: 'uk' }).countryCode).toBe('GB');
  });

  it('requires a flat price in the currency, valid delivery days and a two-letter country', () => {
    const flat = { ...importSettingsFormDefaults, countryCode: 'US', shippingMode: 'flat' as const };
    expect(importSettingsFormSchema.safeParse(flat).success).toBe(false);
    expect(importSettingsFormSchema.safeParse({ ...flat, shippingPrice: '7.90' }).success).toBe(true);
    expect(importSettingsFormSchema.safeParse({ ...flat, shippingPrice: '7.905' }).success).toBe(false);
    expect(importSettingsFormSchema.safeParse({ ...flat, shippingPrice: '1.500' }).success).toBe(false);
    expect(toImportSettings({ ...flat, shippingPrice: '1.500' }).shipping).toBeNull();
    expect(importSettingsFormSchema.safeParse({ ...flat, shippingPrice: '0' }).success).toBe(false);
    expect(toImportSettings({ ...flat, shippingPrice: '7.90', countryCode: 'ch' })).toMatchObject({
      countryCode: 'CH',
      shipping: { mode: 'flat', priceMinor: 790 },
    });

    const base = { ...importSettingsFormDefaults, countryCode: 'US', shippingMode: 'free' as const };
    expect(importSettingsFormSchema.safeParse({ ...base, countryCode: 'USA' }).success).toBe(false);
    expect(importSettingsFormSchema.safeParse({ ...base, shippingMinDays: '5', shippingMaxDays: '2' }).success).toBe(
      false,
    );
    expect(importSettingsFormSchema.safeParse({ ...base, unmanagedStock: '0' }).success).toBe(false);
    expect(importSettingsFormSchema.safeParse({ ...base, unmanagedStock: '1000000' }).success).toBe(false);
  });
});

describe('useMarketplaceInventoryImport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.plan.mockResolvedValue(planned());
    mocks.targets.mockResolvedValue([]);
    mocks.attach.mockResolvedValue(undefined);
    mocks.defaults.mockResolvedValue({ countryCode: null, shipping: null, currency: null });
  });

  function choose(result: { current: ReturnType<typeof useMarketplaceInventoryImport> }) {
    act(() => {
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.COUNTRY_CODE, 'CH');
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.SHIPPING_MODE, 'free');
    });
  }

  it('plans a file with the default settings and exposes the format and loss summary', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(mocks.plan).toHaveBeenCalledWith(
      'seller',
      FILE,
      expect.objectContaining({ currency: 'USD', countryCode: null, shipping: null }),
    );
    expect(result.current.scene).toBe('dry-run');
    expect(result.current.format).toBe('woocommerce');
    expect(result.current.lossSummary).toMatchObject({ listingsSkipped: 1, skipped: 1 });
  });

  it('re-plans the same file with changed settings when they are applied', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    choose(result);
    act(() => {
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.CURRENCY, 'BTC');
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.CONDITION, 'good');
    });
    let applied = false;
    await act(async () => {
      applied = await result.current.applySettings();
    });
    expect(applied).toBe(true);
    expect(mocks.plan).toHaveBeenCalledTimes(2);
    expect(mocks.plan).toHaveBeenLastCalledWith(
      'seller',
      FILE,
      expect.objectContaining({ currency: 'BTC', condition: 'good', countryCode: 'CH', shipping: expect.anything() }),
    );
  });

  it('does not re-plan while the settings are invalid', async () => {
    const { result } = renderHook(() => {
      const hook = useMarketplaceInventoryImport('seller');
      void hook.form.formState.errors;
      return hook;
    });
    await act(async () => {
      await result.current.planFile(FILE);
    });
    act(() => {
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.SHIPPING_MODE, 'flat');
    });
    let applied = true;
    await act(async () => {
      applied = await result.current.applySettings();
    });
    expect(applied).toBe(false);
    expect(mocks.plan).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.form.formState.errors.shippingPrice).toBeDefined());
  });

  it('shows an error toast and the parse-fail scene when re-planning fails', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    choose(result);
    mocks.plan.mockResolvedValue({ status: 'parse-failed', message: 'This file could not be planned.', puts: 0 });
    await act(async () => {
      await result.current.applySettings();
    });
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'error' }));
    expect(result.current.scene).toBe('parse-fail');
  });

  it('keeps canonical files free of settings and loss report', async () => {
    mocks.plan.mockResolvedValue(planned({ format: undefined, lossReport: undefined }));
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.format).toBeUndefined();
    expect(result.current.lossSummary).toBeUndefined();
  });

  it('shows the per-listing failure message after publishing', async () => {
    mocks.publish.mockResolvedValue({
      status: 'complete',
      published: 0,
      synced: 0,
      failed: 2,
      mixed: false,
      message: '1 listing needs a photo before it can be published. Download the result to see which.',
    });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    await act(async () => {
      await result.current.publish();
    });
    expect(result.current.scene).toBe('result');
    expect(result.current.message).toMatch(/needs a photo/);
  });

  it('resets the form, file and report', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    act(() => {
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.CURRENCY, 'BTC');
      result.current.reset();
    });
    expect(result.current.scene).toBe('upload');
    expect(result.current.format).toBeUndefined();
    expect(result.current.form.getValues(IMPORT_SETTINGS_FIELDS.CURRENCY)).toBe('USD');
    let applied = true;
    await act(async () => {
      applied = await result.current.applySettings();
    });
    expect(applied).toBe(false);
  });

  describe('photo phase', () => {
    const TARGETS = [
      {
        listingId: '7718',
        images: [
          { url: 'https://dezentralshop.ch/wp-content/uploads/2025/12/Socken-I-scaled-1.jpg', alt: 'Socks' },
          { url: 'https://dezentralshop.ch/wp-content/uploads/2025/12/Socken-II-scaled-1.jpg', alt: 'Socks' },
        ],
      },
      {
        listingId: '8106',
        images: [{ url: 'https://dezentralshop.ch/wp-content/uploads/2025/12/Formel.jpg', alt: 'Formel T-Shirt Men' }],
      },
    ];
    const COMPLETE = { status: 'complete', published: 2, synced: 3, failed: 0, mixed: false };

    function uploadResults(urls: string[]) {
      return {
        fetchedBytes: 10,
        results: urls.map((url, index) =>
          index === 1
            ? { url, status: 'failed', reason: 'http_error' }
            : { url, status: 'uploaded', media: { id: `m${index}`, altText: 'x' } },
        ),
      };
    }

    it('uploads between plan and publish with progress, attaches the media, then publishes', async () => {
      const order: string[] = [];
      mocks.targets.mockImplementation(async () => {
        order.push('targets');
        return TARGETS;
      });
      mocks.upload.mockImplementation(
        async (params: { urls: string[]; onProgress: (p: { done: number; total: number }) => void }) => {
          order.push('upload');
          params.onProgress({ done: 1, total: params.urls.length });
          return uploadResults(params.urls);
        },
      );
      mocks.attach.mockImplementation(async () => order.push('attach'));
      mocks.publish.mockImplementation(async () => {
        order.push('publish');
        return COMPLETE;
      });
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await act(async () => {
        await result.current.planFile(FILE);
      });

      await act(async () => {
        await result.current.publish();
      });

      expect(order).toEqual(['targets', 'upload', 'attach', 'publish']);
      expect(mocks.upload).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerPubky: 'seller',
          urls: TARGETS.flatMap((target) => target.images.map((image) => image.url)),
        }),
      );
      const { altText } = mocks.upload.mock.calls[0]?.[0] as { altText: (url: string) => string };
      expect(altText('https://dezentralshop.ch/wp-content/uploads/2025/12/Formel.jpg')).toBe('Formel T-Shirt Men');
      const [, , outcomes] = mocks.attach.mock.calls[0] as [
        string,
        string,
        { listingId: string; media: unknown[]; results: { status: string }[] }[],
      ];
      expect(outcomes.map((outcome) => [outcome.listingId, outcome.media.length])).toEqual([
        ['7718', 1],
        ['8106', 1],
      ]);
      expect(outcomes[0]?.results.map((entry) => entry.status)).toEqual(['uploaded', 'failed']);
      expect(result.current.scene).toBe('result');
    });

    it('shows photo progress first and then listing progress', async () => {
      let release: () => void = () => undefined;
      mocks.targets.mockResolvedValue(TARGETS);
      mocks.upload.mockImplementation(
        (params: { urls: string[]; onProgress: (p: { done: number; total: number }) => void }) =>
          new Promise((resolveUpload) => {
            params.onProgress({ done: 2, total: params.urls.length });
            release = () => resolveUpload(uploadResults(params.urls));
          }),
      );
      mocks.publish.mockResolvedValue(COMPLETE);
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await act(async () => {
        await result.current.planFile(FILE);
      });

      let publishing: Promise<void> = Promise.resolve();
      await act(async () => {
        publishing = result.current.publish();
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.progressPhase).toBe('photos'));
      expect(result.current.scene).toBe('progress');
      expect(result.current.progress).toEqual({ done: 2, total: 3 });

      await act(async () => {
        release();
        await publishing;
      });
      expect(result.current.progressPhase).toBe('listings');
    });

    it('counts the listings, not the variant rows, and follows the listing the publish reports', async () => {
      let report: (progress: { done: number; total: number }) => void = () => undefined;
      let finish: () => void = () => undefined;
      mocks.plan.mockResolvedValue(
        planned({ listingCount: 183, counts: { create: 705, update: 0, end: 0, unchanged: 0, conflict: 0 } }),
      );
      mocks.targets.mockResolvedValue([]);
      mocks.publish.mockImplementation(
        (_seller: string, _manifest: string, onProgress: (progress: { done: number; total: number }) => void) =>
          new Promise((resolvePublish) => {
            report = onProgress;
            finish = () => resolvePublish(COMPLETE);
          }),
      );
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await act(async () => {
        await result.current.planFile(FILE);
      });
      expect(result.current.listingCount).toBe(183);

      let publishing: Promise<void> = Promise.resolve();
      await act(async () => {
        publishing = result.current.publish();
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.progress).toEqual({ done: 0, total: 183 }));
      expect(result.current.progressPhase).toBe('listings');

      act(() => report({ done: 76, total: 183 }));
      expect(result.current.progress).toEqual({ done: 76, total: 183 });

      await act(async () => {
        finish();
        await publishing;
      });
    });

    it('only attaches, and fetches nothing, for a stored listing whose photos are unchanged', async () => {
      mocks.targets.mockResolvedValue([
        { listingId: '7718', images: [], keptMedia: [{ id: 'm1' }], sync: { removed: 0, handKept: 0 } },
      ]);
      mocks.publish.mockResolvedValue(COMPLETE);
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await act(async () => {
        await result.current.planFile(FILE);
      });
      await act(async () => {
        await result.current.publish();
      });
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(mocks.attach).toHaveBeenCalledTimes(1);
      const [, , outcomes] = mocks.attach.mock.calls[0] as [
        string,
        string,
        { media: unknown[]; sync: { unchanged: boolean } }[],
      ];
      expect(outcomes[0]?.media).toEqual([{ id: 'm1' }]);
      expect(outcomes[0]?.sync.unchanged).toBe(true);
      expect(mocks.publish).toHaveBeenCalledTimes(1);
    });

    it('skips the photo phase when no listing needs photos', async () => {
      mocks.publish.mockResolvedValue(COMPLETE);
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await act(async () => {
        await result.current.planFile(FILE);
      });
      await act(async () => {
        await result.current.publish();
      });
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(mocks.attach).not.toHaveBeenCalled();
      expect(mocks.publish).toHaveBeenCalledTimes(1);
    });

    it('runs the photo phase again on resume, which skips listings that already hold media', async () => {
      mocks.targets.mockResolvedValueOnce(TARGETS).mockResolvedValueOnce([]);
      mocks.upload.mockImplementation(async (params: { urls: string[] }) => uploadResults(params.urls));
      mocks.publish.mockResolvedValue({ ...COMPLETE, mixed: true });
      mocks.resume.mockResolvedValue(COMPLETE);
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await act(async () => {
        await result.current.planFile(FILE);
      });
      await act(async () => {
        await result.current.publish();
      });
      await act(async () => {
        await result.current.resume();
      });
      expect(mocks.targets).toHaveBeenCalledTimes(2);
      expect(mocks.upload).toHaveBeenCalledTimes(1);
      expect(mocks.resume).toHaveBeenCalledTimes(1);
    });

    it('pauses with Resume, publishing nothing, when the photos cannot be saved, and a resume carries on', async () => {
      mocks.targets.mockResolvedValue(TARGETS);
      mocks.upload.mockRejectedValueOnce(new Error('disk'));
      mocks.resume.mockResolvedValue(COMPLETE);
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await act(async () => {
        await result.current.planFile(FILE);
      });
      await act(async () => {
        await result.current.publish();
      });
      expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'error' }));
      expect(mocks.publish).not.toHaveBeenCalled();
      expect(result.current.scene).toBe('mixed');
      expect(result.current.busy).toBe(false);
      expect(result.current.message).toContain('Photos are paused');

      mocks.upload.mockImplementation(async (params: { urls: string[] }) => uploadResults(params.urls));
      await act(async () => {
        await result.current.resume();
      });
      expect(mocks.resume).toHaveBeenCalledTimes(1);
      expect(mocks.publish).not.toHaveBeenCalled();
      expect(result.current.scene).toBe('result');
    });

    describe('in batches', () => {
      const MANY = Array.from({ length: 600 }, (_, index) => ({
        listingId: `listing-${index}`,
        images: [{ url: `https://shop.example.com/p/${index}.jpg`, alt: 'Photo' }],
      }));
      const okResults = (urls: string[]) => ({
        fetchedBytes: 10,
        results: urls.map((url, index) => ({ url, status: 'uploaded', media: { id: `m${index}`, altText: 'x' } })),
      });

      function gate() {
        let open: () => void = () => {};
        const promise = new Promise<void>((resolve) => {
          open = resolve;
        });
        return { promise, open };
      }

      it('runs every batch before publishing, with progress across batches and the media attached after each', async () => {
        const order: string[] = [];
        const first = gate();
        const second = gate();
        mocks.targets.mockResolvedValue(MANY);
        mocks.upload.mockImplementation(
          async (params: { urls: string[]; onProgress: (p: { done: number; total: number }) => void }) => {
            order.push(`upload ${params.urls.length}`);
            params.onProgress({ done: params.urls.length, total: params.urls.length });
            await (params.urls.length === 500 ? first : second).promise;
            return okResults(params.urls);
          },
        );
        mocks.attach.mockImplementation(async (_s: string, _m: string, outcomes: unknown[]) => {
          order.push(`attach ${outcomes.length}`);
        });
        mocks.publish.mockImplementation(async () => {
          order.push('publish');
          return COMPLETE;
        });
        const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
        await act(async () => {
          await result.current.planFile(FILE);
        });
        let pending: Promise<void> = Promise.resolve();
        act(() => {
          pending = result.current.publish();
        });
        await waitFor(() => expect(result.current.batchInfo).toEqual({ batch: 1, batches: 2 }));
        expect(result.current.progressPhase).toBe('photos');
        expect(result.current.progress).toEqual({ done: 500, total: 600 });
        first.open();
        await waitFor(() => expect(result.current.batchInfo).toEqual({ batch: 2, batches: 2 }));
        expect(result.current.progress).toEqual({ done: 600, total: 600 });
        second.open();
        await act(async () => {
          await pending;
        });
        expect(order).toEqual(['upload 500', 'attach 500', 'upload 100', 'attach 100', 'publish']);
        expect(result.current.batchInfo).toBeUndefined();
      });

      it('shows the wait the photo service asked for, and clears it when the wait is over', async () => {
        mocks.targets.mockResolvedValue(TARGETS);
        mocks.publish.mockResolvedValue(COMPLETE);
        const waiting = gate();
        mocks.upload.mockImplementation(
          async (params: { urls: string[]; onWait: (seconds: number | null) => void }) => {
            params.onWait(42);
            await waiting.promise;
            params.onWait(null);
            return uploadResults(params.urls);
          },
        );
        const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
        await act(async () => {
          await result.current.planFile(FILE);
        });
        let pending: Promise<void> = Promise.resolve();
        act(() => {
          pending = result.current.publish();
        });
        await waitFor(() => expect(result.current.waitSeconds).toBe(42));
        expect(mocks.publish).not.toHaveBeenCalled();
        waiting.open();
        await act(async () => {
          await pending;
        });
        expect(result.current.waitSeconds).toBeNull();
        expect(mocks.publish).toHaveBeenCalledTimes(1);
      });

      it('stops with Resume, publishing nothing, when the photo service will not serve more', async () => {
        mocks.targets.mockResolvedValue(TARGETS);
        mocks.upload.mockImplementation(async (params: { urls: string[] }) => ({
          fetchedBytes: 0,
          results: params.urls.map((url) => ({ url, status: 'failed', reason: 'rate_limited' })),
        }));
        const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
        await act(async () => {
          await result.current.planFile(FILE);
        });
        await act(async () => {
          await result.current.publish();
        });
        expect(mocks.attach).not.toHaveBeenCalled();
        expect(mocks.publish).not.toHaveBeenCalled();
        expect(result.current.scene).toBe('mixed');
        expect(result.current.message).toBe(
          'Photos are paused: 0 of 3 loaded. The photo service needs a rest. Resume to load the rest; nothing is published for those listings yet.',
        );
      });

      it('says in the dry run how many photos and batches publishing will take', async () => {
        mocks.plan.mockResolvedValueOnce(planned({ photos: { count: 725, batches: 2, pauses: 1 } }));
        const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
        await act(async () => {
          await result.current.planFile(FILE);
        });
        expect(result.current.photoPlan).toEqual({ count: 725, batches: 2, pauses: 1 });
        act(() => result.current.reset());
        expect(result.current.photoPlan).toBeUndefined();
      });
    });

    it('stops without publishing, keeping what had loaded, when the dialog closes during the photo phase', async () => {
      mocks.targets.mockResolvedValue(TARGETS);
      mocks.upload.mockImplementation(
        (params: { urls: string[]; signal: AbortSignal }) =>
          new Promise((resolveUpload) => {
            params.signal.addEventListener('abort', () => resolveUpload(uploadResults(params.urls)));
          }),
      );
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await act(async () => {
        await result.current.planFile(FILE);
      });
      let publishing: Promise<void> = Promise.resolve();
      await act(async () => {
        publishing = result.current.publish();
        await Promise.resolve();
      });
      await act(async () => {
        result.current.reset();
        await publishing;
      });
      // What had loaded is written so a resume carries on from it; nothing is published.
      expect(mocks.attach).toHaveBeenCalled();
      expect(mocks.publish).not.toHaveBeenCalled();
      expect(result.current.scene).toBe('upload');
    });
  });
});

function choose(result: { current: ReturnType<typeof useMarketplaceInventoryImport> }) {
  act(() => {
    result.current.form.setValue(IMPORT_SETTINGS_FIELDS.COUNTRY_CODE, 'CH');
    result.current.form.setValue(IMPORT_SETTINGS_FIELDS.SHIPPING_MODE, 'free');
  });
}

describe('shipping and ships-from (C10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.plan.mockResolvedValue(planned());
    mocks.defaults.mockResolvedValue({ countryCode: null, shipping: null, currency: null });
  });

  it('prefills the country and shipping from the shop and the latest listing, in fields the seller has not touched', async () => {
    mocks.defaults.mockResolvedValue({
      countryCode: 'CH',
      shipping: { mode: 'flat', priceMinor: 790, minDays: 2, maxDays: 4 },
      currency: 'USD',
    });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(mocks.defaults).toHaveBeenCalledWith('seller');
    expect(result.current.form.getValues()).toMatchObject({
      countryCode: 'CH',
      shippingMode: 'flat',
      shippingPrice: '7.90',
      shippingMinDays: '2',
      shippingMaxDays: '4',
    });
    expect(mocks.plan).toHaveBeenCalledWith(
      'seller',
      FILE,
      expect.objectContaining({
        countryCode: 'CH',
        shipping: { mode: 'flat', priceMinor: 790, minDays: 2, maxDays: 4 },
      }),
    );
    expect(result.current.publishDisabledReason).toBeUndefined();
  });

  it('keeps what the seller already typed, and asks once per import', async () => {
    mocks.defaults.mockResolvedValue({ countryCode: 'CH', shipping: null, currency: null });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    act(() => {
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.COUNTRY_CODE, 'DE', { shouldDirty: true });
    });
    await act(async () => {
      await result.current.planFile(FILE);
      await result.current.planFile(FILE);
    });
    expect(result.current.form.getValues('countryCode')).toBe('DE');
    expect(mocks.defaults).toHaveBeenCalledTimes(1);
  });

  it('does not offer a flat price in another currency than the form uses', async () => {
    mocks.defaults.mockResolvedValue({
      countryCode: null,
      shipping: { mode: 'flat', priceMinor: 500, minDays: 1, maxDays: 2 },
      currency: 'SEK',
    });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.form.getValues('shippingMode')).toBe('');
    expect(result.current.form.getValues('currency')).toBe('USD');
  });

  it('takes the latest listing currency with its flat price when the form offers that currency', async () => {
    mocks.defaults.mockResolvedValue({
      countryCode: null,
      shipping: { mode: 'flat', priceMinor: 500, minDays: 1, maxDays: 2 },
      currency: 'CHF',
    });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.form.getValues()).toMatchObject({
      currency: 'CHF',
      shippingMode: 'flat',
      shippingPrice: '5.00',
    });
  });

  it('keeps a currency the seller chose and offers no flat price in another one', async () => {
    mocks.defaults.mockResolvedValue({
      countryCode: null,
      shipping: { mode: 'flat', priceMinor: 500, minDays: 1, maxDays: 2 },
      currency: 'CHF',
    });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    act(() => {
      result.current.form.setValue('currency', 'EUR', { shouldDirty: true });
    });
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.form.getValues('currency')).toBe('EUR');
    expect(result.current.form.getValues('shippingMode')).toBe('');
  });

  it('requires both choices in the dry run: Publish stays off, with the reason, until they are applied', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.publishDisabledReason).toBe(
      'Choose a shipping option and where your listings ship from, then apply the settings.',
    );

    act(() => {
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.COUNTRY_CODE, 'CH');
    });
    expect(result.current.publishDisabledReason).toMatch(/shipping option, then apply/);

    choose(result);
    expect(result.current.publishDisabledReason).toBe('Apply your changed settings before publishing.');

    await act(async () => {
      await result.current.applySettings();
    });
    expect(result.current.publishDisabledReason).toBeUndefined();
  });

  it('lets one click choose free shipping and apply, when the country is set', async () => {
    mocks.defaults.mockResolvedValue({ countryCode: 'CH', shipping: null, currency: null });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.publishDisabledReason).toMatch(/shipping option, then apply/);
    let applied = false;
    await act(async () => {
      applied = await result.current.chooseFreeShipping();
    });
    expect(applied).toBe(true);
    expect(mocks.plan).toHaveBeenLastCalledWith(
      'seller',
      FILE,
      expect.objectContaining({ shipping: { mode: 'free', minDays: 3, maxDays: 10 }, countryCode: 'CH' }),
    );
    expect(result.current.publishDisabledReason).toBeUndefined();
  });

  it('does not hold a canonical file back for settings it does not use', async () => {
    mocks.plan.mockResolvedValue(planned({ format: undefined, lossReport: undefined }));
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.publishDisabledReason).toBeUndefined();
  });
});

describe('publish gates (C11)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.targets.mockResolvedValue([]);
    mocks.attach.mockResolvedValue(undefined);
    mocks.defaults.mockResolvedValue({
      countryCode: 'CH',
      shipping: { mode: 'free', minDays: 3, maxDays: 10 },
      currency: null,
    });
  });

  it('shows why listings will be saved paused when a gate blocks, and nothing when they pass', async () => {
    mocks.plan.mockResolvedValue(
      planned({ publishGate: { reason: 'no-method', ships: true, pausing: 2, keptLive: [] } }),
    );
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.publishNotice?.title).toMatch(
      /^Listings will be saved as paused\. Configure a payment method/,
    );

    mocks.plan.mockResolvedValue(
      planned({ publishGate: { reason: 'no-delivery-key', ships: true, pausing: 2, keptLive: [] } }),
    );
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.publishNotice?.body).toMatch(/delivery key/);

    mocks.plan.mockResolvedValue(planned());
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.publishNotice).toBeUndefined();
  });

  it('shows the seller outage explanation when Paykit cannot check the payment settings', async () => {
    mocks.plan.mockResolvedValue(
      planned({ publishGate: { reason: 'paykit-unreachable', ships: true, pausing: 1, keptLive: [] } }),
    );
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.publishNotice?.title).toContain('Paykit is temporarily unreachable, retrying…');
    expect(result.current.publishNotice?.body).toBe(
      'Your payment settings are unchanged. You can keep preparing drafts; publishing unlocks on its own as soon as Paykit is back.',
    );
  });

  it('says which listings stay live, and what to fix, when some are live and some are new', async () => {
    mocks.plan.mockResolvedValue(
      planned({
        publishGate: {
          reason: 'no-method',
          ships: true,
          pausing: 1,
          keptLive: [
            { listingId: 'a', title: 'Vintage leather boots' },
            { listingId: 'b', title: 'Wool hat' },
          ],
        },
      }),
    );
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.publishNotice?.title).toMatch(/^New and paused listings will be saved as paused\./);
    expect(result.current.publishNotice?.keptLive).toEqual({
      line: '2 listings are live: kept live; fix payment method to keep publishing',
      titles: ['Vintage leather boots', 'Wool hat'],
      total: 2,
    });

    mocks.plan.mockResolvedValue(
      planned({
        publishGate: {
          reason: 'no-delivery-key',
          ships: true,
          pausing: 0,
          keptLive: [{ listingId: 'a', title: 'Vintage leather boots' }],
        },
      }),
    );
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(result.current.publishNotice?.title).toMatch(/^Listings that are live stay live\./);
    expect(result.current.publishNotice?.keptLive?.line).toBe(
      '1 listing is live: kept live; fix delivery key to keep publishing',
    );
  });

  it('retranslates an existing completion when the locale changes, keeping mixed outcomes and skipped changes', async () => {
    const actual = await vi.importActual<typeof import('next-intl')>('next-intl');
    const translate = vi.spyOn(intl, 'useTranslations').mockImplementation(actual.useTranslations);
    let locale: 'pt-BR' | 'pt-PT' = 'pt-BR';
    function Wrapper(props: { children: ReactNode }) {
      return createElement(actual.NextIntlClientProvider, {
        ...props,
        locale,
        messages: locale === 'pt-BR' ? brazilian : portuguese,
        timeZone: 'UTC',
      });
    }
    mocks.plan.mockResolvedValue(planned());
    mocks.publish.mockResolvedValue({
      status: 'complete',
      published: 3,
      synced: 3,
      failed: 1,
      mixed: true,
      completionNotice: { kind: 'invalid', count: 1 },
      paused: 2,
      pausedReason: 'no-method',
      keptLive: 1,
      keptLiveReason: 'no-delivery-key',
      skippedChanges: 2,
      message: 'English service copy',
    });
    try {
      const { result, rerender } = renderHook(() => useMarketplaceInventoryImport('seller'), { wrapper: Wrapper });
      await act(async () => {
        await result.current.planFile(FILE);
      });
      await act(async () => {
        await result.current.publish();
      });
      expect(result.current.message).toContain('2 anúncios foram salvos como pausados');
      expect(result.current.message).toContain('1 anúncio não foi publicado.');
      expect(result.current.message).toContain('publique sua chave de entrega.');
      expect(result.current.message).toContain('2 alterações foram ignoradas.');
      locale = 'pt-PT';
      rerender();
      expect(result.current.message).toContain('2 anúncios foram guardados como suspensos');
      expect(result.current.message).toContain('publique a sua chave de entrega.');
      expect(result.current.message).not.toContain('English service copy');
      expect(mocks.publish).toHaveBeenCalledTimes(1);
    } finally {
      translate.mockRestore();
    }
  });

  it('shows the paused count and reason after publishing', async () => {
    mocks.plan.mockResolvedValue(
      planned({ publishGate: { reason: 'no-method', ships: true, pausing: 2, keptLive: [] } }),
    );
    mocks.publish.mockResolvedValue({
      status: 'complete',
      published: 2,
      synced: 2,
      failed: 0,
      mixed: false,
      paused: 2,
      pausedReason: 'no-method',
      message: 'Canonical CSV copy must not appear in the translated summary.',
    });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(FILE);
    });
    await act(async () => {
      await result.current.publish();
    });
    expect(result.current.scene).toBe('result');
    expect(result.current.message).toBe('2 listings were saved as paused: no payment method set up.');
  });
});

describe('useMarketplaceInventoryImport, from a WooCommerce store URL', () => {
  const priced = (currency: string) =>
    asOpaque<StoreApiProduct>({
      id: 1,
      type: 'simple',
      name: 'Mug',
      prices: {
        price: '2500',
        regular_price: '2500',
        sale_price: '2500',
        currency_code: currency,
        currency_minor_unit: 2,
      },
    });
  const catalog = (currency = 'BTC'): WooStoreCatalog => ({
    storeUrl: 'https://shop.example.com',
    products: [priced(currency)],
    variations: {},
    unreadProducts: 0,
    total: 1,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchCatalog.mockResolvedValue({ ok: true, catalog: catalog() });
    mocks.storePlan.mockResolvedValue(planned({ format: 'woocommerce_store' }));
    mocks.plan.mockResolvedValue(planned());
    mocks.targets.mockResolvedValue([]);
    mocks.defaults.mockResolvedValue({ countryCode: null, shipping: null, currency: null });
  });

  function type(result: { current: ReturnType<typeof useMarketplaceInventoryImport> }, address: string) {
    act(() => {
      result.current.storeForm.setValue('storeUrl', address);
    });
  }

  it('reads the catalogue, takes the store currency, and plans it into the same dry run', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    type(result, ' https://shop.example.com/product/mug ');
    let ready = false;
    await act(async () => {
      ready = await result.current.submitStoreUrl();
    });
    expect(ready).toBe(true);
    expect(mocks.fetchCatalog).toHaveBeenCalledWith(
      expect.objectContaining({ storeUrl: 'https://shop.example.com', signal: expect.any(AbortSignal) }),
    );
    expect(mocks.storePlan).toHaveBeenCalledWith(
      'seller',
      expect.objectContaining({ storeUrl: 'https://shop.example.com' }),
      expect.objectContaining({ currency: 'BTC', countryCode: null, shipping: null }),
      IMPORT_CURRENCY_OPTIONS,
    );
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(result.current.scene).toBe('dry-run');
    expect(result.current.format).toBe('woocommerce_store');
    expect(result.current.fileName).toBe('shop.example.com');
    expect(result.current.publishDisabledReason).toContain('shipping option and where your listings ship from');
  });

  it('takes a store currency the listing form offers, such as Swiss francs, and plans in it', async () => {
    mocks.fetchCatalog.mockResolvedValueOnce({ ok: true, catalog: catalog('CHF') });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    type(result, 'dezentralshop.ch');
    await act(async () => {
      expect(await result.current.submitStoreUrl()).toBe(true);
    });
    expect(result.current.form.getValues('currency')).toBe('CHF');
    expect(mocks.storePlan).toHaveBeenCalledWith(
      'seller',
      expect.anything(),
      expect.objectContaining({ currency: 'CHF' }),
      IMPORT_CURRENCY_OPTIONS,
    );
  });

  it('shows how far the reading has got, pages first and then each product option', async () => {
    let finish: (value: unknown) => void = () => {};
    mocks.fetchCatalog.mockImplementationOnce(
      (params: { onProgress?: (progress: { phase: string; done: number; total: number }) => void }) =>
        new Promise((resolve) => {
          params.onProgress?.({ phase: 'pages', done: 2, total: 3 });
          finish = resolve;
        }),
    );
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    type(result, 'shop.example.com');
    let pending: Promise<boolean> = Promise.resolve(false);
    act(() => {
      pending = result.current.submitStoreUrl();
    });
    await waitFor(() => expect(result.current.scene).toBe('fetch'));
    expect(result.current.fetchPhase).toBe('pages');
    expect(result.current.progress).toEqual({ done: 2, total: 3 });
    expect(result.current.busy).toBe(true);
    await act(async () => {
      finish({ ok: true, catalog: catalog() });
      await pending;
    });
    expect(result.current.scene).toBe('dry-run');
    expect(result.current.progress).toBeUndefined();
  });

  it('shows the reason in plain words and plans nothing when the store cannot be read', async () => {
    mocks.fetchCatalog.mockResolvedValueOnce({
      ok: false,
      reason: 'not_woocommerce',
      message: 'That does not look like a WooCommerce store, or its public product list is switched off.',
    });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    type(result, 'shop.example.com');
    await act(async () => {
      expect(await result.current.submitStoreUrl()).toBe(false);
    });
    expect(result.current.scene).toBe('parse-fail');
    expect(result.current.message).toBe(
      'That does not look like a WooCommerce store, or its public product list is switched off.',
    );
    expect(result.current.busy).toBe(false);
    expect(mocks.storePlan).not.toHaveBeenCalled();
  });

  it('shows the planner refusal, such as a currency the listing form does not offer', async () => {
    mocks.storePlan.mockResolvedValueOnce({
      status: 'parse-failed',
      message:
        'This store sells in NOK. Pubky listings can be priced in USD, CHF, and prices are never converted. Nothing was imported.',
      puts: 0,
    });
    mocks.fetchCatalog.mockResolvedValueOnce({ ok: true, catalog: catalog('NOK') });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    type(result, 'shop.example.com');
    await act(async () => {
      expect(await result.current.submitStoreUrl()).toBe(false);
    });
    expect(result.current.scene).toBe('parse-fail');
    expect(result.current.message).toContain('This store sells in NOK');
    expect(result.current.form.getValues('currency')).toBe('USD');
  });

  it('does not read anything for an address that is not a store address', async () => {
    const { result } = renderHook(() => {
      const hook = useMarketplaceInventoryImport('seller');
      void hook.storeForm.formState.errors;
      return hook;
    });
    for (const address of ['', 'http://shop.example.com', 'https://localhost', 'javascript:alert(1)']) {
      type(result, address);
      await act(async () => {
        expect(await result.current.submitStoreUrl()).toBe(false);
      });
    }
    expect(mocks.fetchCatalog).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.storeForm.formState.errors.storeUrl).toBeDefined());
  });

  it('re-plans the catalogue it already read when the settings are applied, without reading the store again', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    type(result, 'shop.example.com');
    await act(async () => {
      await result.current.submitStoreUrl();
    });
    act(() => {
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.COUNTRY_CODE, 'CH');
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.SHIPPING_MODE, 'free');
      result.current.form.setValue(IMPORT_SETTINGS_FIELDS.UNMANAGED_STOCK, '4');
    });
    await act(async () => {
      expect(await result.current.applySettings()).toBe(true);
    });
    expect(mocks.fetchCatalog).toHaveBeenCalledTimes(1);
    expect(mocks.storePlan).toHaveBeenCalledTimes(2);
    expect(mocks.storePlan).toHaveBeenLastCalledWith(
      'seller',
      expect.objectContaining({ storeUrl: 'https://shop.example.com' }),
      expect.objectContaining({ countryCode: 'CH', shipping: expect.anything(), unmanagedStock: 4 }),
      IMPORT_CURRENCY_OPTIONS,
    );
  });

  it('is replaced by a file chosen afterwards, and by a reset, which also cancels a reading in progress', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    type(result, 'shop.example.com');
    await act(async () => {
      await result.current.submitStoreUrl();
    });
    await act(async () => {
      await result.current.planFile(FILE);
    });
    expect(mocks.plan).toHaveBeenCalledWith('seller', FILE, expect.anything());
    await act(async () => {
      await result.current.applySettings();
    });
    expect(mocks.storePlan).toHaveBeenCalledTimes(1);

    let signal: AbortSignal | undefined;
    mocks.fetchCatalog.mockImplementationOnce((params: { signal: AbortSignal }) => {
      signal = params.signal;
      return new Promise(() => {});
    });
    type(result, 'other.example.com');
    act(() => {
      void result.current.submitStoreUrl();
    });
    await waitFor(() => expect(signal).toBeDefined());
    act(() => result.current.reset());
    expect(signal?.aborted).toBe(true);
    expect(result.current.scene).toBe('upload');
    expect(result.current.storeForm.getValues('storeUrl')).toBe('');
  });
});

describe('useMarketplaceInventoryImport, an unfinished import', () => {
  const FOUND = { manifestId: 'manifest_old', createdAt: 1, listings: { done: 120, total: 279 }, photosLeft: 605 };
  const OLDER = { manifestId: 'manifest_older', createdAt: 0, listings: { done: 0, total: 4 }, photosLeft: 8 };
  const TARGETS = [{ listingId: 'a', images: [{ url: 'https://shop.example.com/a.jpg', alt: 'A' }] }];
  const COMPLETE = { status: 'complete', published: 159, synced: 159, failed: 0, mixed: false };
  const uploadOk = async (params: { urls: string[] }) => ({
    fetchedBytes: 10,
    results: params.urls.map((url) => ({ url, status: 'uploaded', media: { id: 'm', altText: 'x' } })),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findUnfinished.mockResolvedValue(FOUND);
    mocks.markStarted.mockResolvedValue(undefined);
    mocks.discard.mockResolvedValue({ removedFiles: 3, failedFiles: 0, cleared: true });
    mocks.plan.mockResolvedValue(planned());
    mocks.targets.mockResolvedValue(TARGETS);
    mocks.attach.mockResolvedValue(undefined);
    mocks.upload.mockImplementation(uploadOk);
    mocks.resume.mockResolvedValue(COMPLETE);
    mocks.defaults.mockResolvedValue({ countryCode: null, shipping: null, currency: null });
  });

  it('is offered as soon as the import is opened, with what is done and what is left', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    expect(mocks.findUnfinished).toHaveBeenCalledWith('seller');
    expect(result.current.scene).toBe('upload');
  });

  it('is not looked for without a signed-in seller, and a failed look is no banner and no crash', async () => {
    const { result: signedOut } = renderHook(() => useMarketplaceInventoryImport(null));
    expect(signedOut.current.unfinished).toBeUndefined();
    expect(mocks.findUnfinished).not.toHaveBeenCalled();

    mocks.findUnfinished.mockRejectedValue(new Error('storage unavailable'));
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(mocks.findUnfinished).toHaveBeenCalled());
    expect(result.current.unfinished).toBeUndefined();
  });

  it('comes back after a reload: a new page finds the same import', async () => {
    const first = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(first.result.current.unfinished).toEqual(FOUND));
    first.unmount();
    const reloaded = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(reloaded.result.current.unfinished).toEqual(FOUND));
    expect(mocks.findUnfinished).toHaveBeenCalledTimes(2);
  });

  it('is looked for again when the dialog is opened or closed, so a stale banner never shows', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    mocks.findUnfinished.mockResolvedValue(null);
    act(() => result.current.reset());
    await waitFor(() => expect(result.current.unfinished).toBeUndefined());
    expect(mocks.findUnfinished).toHaveBeenCalledTimes(2);
  });

  it('resumes the photo batches that are left and then the publish, on the stored import, without planning again', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    // Once it finishes, the stored import is gone, so the look at the end finds nothing.
    mocks.findUnfinished.mockResolvedValue(null);
    await act(async () => {
      await result.current.resumeUnfinished();
    });
    expect(mocks.targets).toHaveBeenCalledWith('seller', 'manifest_old');
    expect(mocks.attach).toHaveBeenCalledWith('seller', 'manifest_old', expect.any(Array));
    expect(mocks.resume).toHaveBeenCalledWith('seller', 'manifest_old', expect.any(Function));
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.markStarted).not.toHaveBeenCalled();
    expect(result.current.scene).toBe('result');
    expect(result.current.unfinished).toBeUndefined();
  });

  it('shows the photos left while it resumes, and stops with Resume again if the photos cannot all be loaded', async () => {
    mocks.upload.mockImplementation(async (params: { urls: string[] }) => ({
      fetchedBytes: 0,
      results: params.urls.map((url) => ({ url, status: 'failed', reason: 'rate_limited' })),
    }));
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    await act(async () => {
      await result.current.resumeUnfinished();
    });
    expect(result.current.scene).toBe('mixed');
    expect(mocks.resume).not.toHaveBeenCalled();

    mocks.upload.mockImplementation(uploadOk);
    await act(async () => {
      await result.current.resume();
    });
    expect(mocks.resume).toHaveBeenCalledWith('seller', 'manifest_old', expect.any(Function));
    expect(result.current.scene).toBe('result');
  });

  it('carries on after the conflict a resumed import runs into, as any import does', async () => {
    mocks.resume.mockResolvedValue({ status: 'conflict', listingId: 'boots_01', message: 'changed' });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    await act(async () => {
      await result.current.resumeUnfinished();
    });
    expect(result.current.scene).toBe('conflict');
    expect(result.current.message).toBe('changed');
  });

  it('is discarded on request: the stored import is cleared, the banner goes, and an older one is offered next', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    mocks.findUnfinished.mockResolvedValue(OLDER);
    await act(async () => {
      await result.current.discardUnfinished();
    });
    expect(mocks.discard).toHaveBeenCalledWith('seller', 'manifest_old');
    expect(mocks.resume).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.unfinished).toEqual(OLDER));
    mocks.findUnfinished.mockResolvedValue(null);
    await act(async () => {
      await result.current.discardUnfinished();
    });
    expect(mocks.discard).toHaveBeenLastCalledWith('seller', 'manifest_older');
    expect(result.current.unfinished).toBeUndefined();
  });

  it('asks first: pressing Discard only asks, Keep it withdraws the question, and the dialog closing clears it', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    expect(result.current.confirmingDiscard).toBe(false);
    act(() => result.current.askDiscardUnfinished());
    expect(result.current.confirmingDiscard).toBe(true);
    expect(mocks.discard).not.toHaveBeenCalled();
    act(() => result.current.keepUnfinished());
    expect(result.current.confirmingDiscard).toBe(false);
    act(() => result.current.askDiscardUnfinished());
    act(() => result.current.reset());
    expect(result.current.confirmingDiscard).toBe(false);
    expect(mocks.discard).not.toHaveBeenCalled();
  });

  it('closes the question when the seller confirms, and deletes only then', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    act(() => result.current.askDiscardUnfinished());
    await act(async () => {
      await result.current.discardUnfinished();
    });
    expect(mocks.discard).toHaveBeenCalledWith('seller', 'manifest_old');
    expect(result.current.confirmingDiscard).toBe(false);
  });

  it('keeps the import and says so when a photo file could not be deleted from the homeserver, and Discard can be tried again', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    mocks.discard.mockResolvedValueOnce({ removedFiles: 4, failedFiles: 2, cleared: false });
    await act(async () => {
      await result.current.discardUnfinished();
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'error',
        description: expect.stringContaining('2 photo files could not be removed from your homeserver'),
      }),
    );
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    expect(result.current.busy).toBe(false);

    mocks.findUnfinished.mockResolvedValue(null);
    await act(async () => {
      await result.current.discardUnfinished();
    });
    expect(mocks.discard).toHaveBeenCalledTimes(2);
    expect(result.current.unfinished).toBeUndefined();
  });

  it('says one photo file in the singular, and tells the seller when Discard fails outright', async () => {
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    mocks.discard.mockResolvedValueOnce({ removedFiles: 0, failedFiles: 1, cleared: false });
    await act(async () => {
      await result.current.discardUnfinished();
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      expect.objectContaining({ description: expect.stringContaining('1 photo file could not be removed') }),
    );
    mocks.discard.mockRejectedValueOnce(new Error('storage unavailable'));
    await act(async () => {
      await result.current.discardUnfinished();
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      expect.objectContaining({ description: 'The import could not be discarded. Try again.' }),
    );
    expect(result.current.busy).toBe(false);
  });

  describe('looking again when an import ends in this session', () => {
    it('after a finish with some listings failed (mixed), so the banner shows the import that is left', async () => {
      mocks.findUnfinished.mockResolvedValue(null);
      mocks.publish.mockResolvedValue({ status: 'complete', published: 3, synced: 3, failed: 1, mixed: true });
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await waitFor(() => expect(mocks.findUnfinished).toHaveBeenCalledTimes(1));
      await act(async () => {
        await result.current.planFile(new File(['x'], 'p.csv'));
      });
      mocks.findUnfinished.mockResolvedValue(FOUND);
      await act(async () => {
        await result.current.publish();
      });
      expect(result.current.scene).toBe('mixed');
      await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    });

    it('after a clean finish, so a banner for the import that just finished goes away', async () => {
      mocks.publish.mockResolvedValue(COMPLETE);
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
      mocks.findUnfinished.mockResolvedValue(null);
      await act(async () => {
        await result.current.planFile(new File(['x'], 'p.csv'));
      });
      await act(async () => {
        await result.current.publish();
      });
      expect(result.current.scene).toBe('result');
      await waitFor(() => expect(result.current.unfinished).toBeUndefined());
    });

    it('after the route asked to wait too long to carry on (rate limited) and after the photos were paused', async () => {
      mocks.findUnfinished.mockResolvedValue(null);
      mocks.publish.mockResolvedValue({ status: 'rate-limited', message: 'Too many inventory requests.' });
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await waitFor(() => expect(mocks.findUnfinished).toHaveBeenCalledTimes(1));
      await act(async () => {
        await result.current.planFile(new File(['x'], 'p.csv'));
      });
      mocks.findUnfinished.mockResolvedValue(FOUND);
      await act(async () => {
        await result.current.publish();
      });
      expect(result.current.scene).toBe('mixed');
      await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));

      mocks.findUnfinished.mockResolvedValue(null);
      mocks.upload.mockImplementation(async (params: { urls: string[] }) => ({
        fetchedBytes: 0,
        results: params.urls.map((url) => ({ url, status: 'failed', reason: 'rate_limited' })),
      }));
      await act(async () => {
        await result.current.resume();
      });
      mocks.findUnfinished.mockResolvedValue(OLDER);
      await act(async () => {
        await result.current.resume();
      });
      expect(result.current.scene).toBe('mixed');
      await waitFor(() => expect(result.current.unfinished).toEqual(OLDER));
    });

    it('after an answered conflict', async () => {
      mocks.publish.mockResolvedValue({ status: 'conflict', listingId: 'boots_01', message: 'changed' });
      const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
      await waitFor(() => expect(mocks.findUnfinished).toHaveBeenCalled());
      await act(async () => {
        await result.current.planFile(new File(['x'], 'p.csv'));
      });
      await act(async () => {
        await result.current.publish();
      });
      expect(result.current.scene).toBe('conflict');
    });
  });

  it('marks an import as started when Publish is pressed, before the first photo, so closing at once still leaves it to resume', async () => {
    const order: string[] = [];
    mocks.findUnfinished.mockResolvedValue(null);
    mocks.markStarted.mockImplementation(async () => order.push('started'));
    mocks.targets.mockImplementation(async () => {
      order.push('targets');
      return TARGETS;
    });
    mocks.publish.mockResolvedValue(COMPLETE);
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(new File(['x'], 'p.csv'));
    });
    await act(async () => {
      await result.current.publish();
    });
    expect(order).toEqual(['started', 'targets']);
    expect(mocks.markStarted).toHaveBeenCalledWith('seller', 'manifest_1');
  });

  it('is offered again, with what the closed run finished, when the dialog is closed in the middle of the photos', async () => {
    mocks.findUnfinished.mockResolvedValue(null);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.upload.mockImplementation(async (params: { urls: string[]; signal: AbortSignal }) => {
      await gate;
      return {
        fetchedBytes: 0,
        results: params.urls.map((url) => ({ url, status: 'failed', reason: 'cancelled' })),
      };
    });
    const { result } = renderHook(() => useMarketplaceInventoryImport('seller'));
    await act(async () => {
      await result.current.planFile(new File(['x'], 'p.csv'));
    });
    let publishing: Promise<void> = Promise.resolve();
    act(() => {
      publishing = result.current.publish();
    });
    await waitFor(() => expect(mocks.upload).toHaveBeenCalled());
    act(() => result.current.reset());
    // What the closed run wrote after the dialog closed shows up in the next look.
    mocks.findUnfinished.mockResolvedValue(FOUND);
    release();
    await act(async () => {
      await publishing;
    });
    await waitFor(() => expect(result.current.unfinished).toEqual(FOUND));
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(result.current.scene).toBe('upload');
  });

  it('resets busy and scene cleanly on seller switch during a deferred store fetch and ignores Seller A late responses', async () => {
    const sellerA = 'a'.repeat(52);
    const sellerB = 'b'.repeat(52);
    let resolveFetchA!: (value: unknown) => void;
    mocks.findUnfinished.mockResolvedValue(null);
    mocks.fetchCatalog.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetchA = resolve;
        }),
    );

    const { result, rerender } = renderHook(({ seller }) => useMarketplaceInventoryImport(seller), {
      initialProps: { seller: sellerA as string | null },
    });

    act(() => {
      result.current.storeForm.setValue('storeUrl', 'https://shop.example.com');
    });
    let submittingA: Promise<boolean> = Promise.resolve(false);
    act(() => {
      submittingA = result.current.submitStoreUrl();
    });
    await waitFor(() => expect(result.current.busy).toBe(true));
    expect(result.current.scene).toBe('fetch');

    // Switch to Seller B while Seller A's store fetch is still pending.
    rerender({ seller: sellerB });
    expect(result.current.busy).toBe(false);
    expect(result.current.scene).toBe('upload');

    // Seller A's deferred response arrives late and must be discarded cleanly.
    await act(async () => {
      resolveFetchA({ ok: false, message: 'stale error from seller A' });
      await submittingA;
    });
    expect(result.current.busy).toBe(false);
    expect(result.current.scene).toBe('upload');
    expect(result.current.message).toBeUndefined();
  });

  it('resets busy and scene cleanly on seller switch during a deferred image upload and discards late completions', async () => {
    const sellerA = 'a'.repeat(52);
    const sellerB = 'b'.repeat(52);
    let resolveUploadA!: () => void;
    mocks.findUnfinished.mockResolvedValue(null);
    mocks.upload.mockImplementationOnce(async (params: { urls: string[] }) => {
      await new Promise<void>((resolve) => {
        resolveUploadA = resolve;
      });
      return {
        fetchedBytes: 0,
        results: params.urls.map((url) => ({ url, status: 'failed', reason: 'cancelled' })),
      };
    });

    const { result, rerender } = renderHook(({ seller }) => useMarketplaceInventoryImport(seller), {
      initialProps: { seller: sellerA as string | null },
    });
    await act(async () => {
      await result.current.planFile(new File(['x'], 'p.csv'));
    });

    let publishingA: Promise<void> = Promise.resolve();
    act(() => {
      publishingA = result.current.publish();
    });
    await waitFor(() => expect(mocks.upload).toHaveBeenCalled());
    expect(result.current.busy).toBe(true);
    expect(result.current.scene).toBe('progress');

    // Switch to Seller B mid-upload.
    await act(async () => {
      rerender({ seller: sellerB });
    });
    expect(result.current.busy).toBe(false);
    expect(result.current.scene).toBe('upload');
    expect(result.current.step).toBe(1);
    expect(result.current.progress).toBeUndefined();

    // Seller A's deferred upload resolves late; Seller B's state stays clean and publish is never called.
    mocks.findUnfinished.mockResolvedValue(FOUND);
    await act(async () => {
      resolveUploadA();
      await publishingA;
    });
    expect(result.current.busy).toBe(false);
    expect(result.current.scene).toBe('upload');
    expect(mocks.publish).not.toHaveBeenCalled();
  });
});
