import { act, renderHook, waitFor } from '@testing-library/react';
import { buildShop } from 'pubky-market-specs';
import type { ChangeEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMAGE_MAX_RAW_SIZE } from '@/config/images';
import { bumpAuthEpoch } from '@/controllers/auth/auth-epoch';
import { endAuthScope } from '@/controllers/auth/auth-scope';
import { CommerceController } from '@/controllers/commerce/commerce';
import { type CommerceShopRecord, commerceShopRecordSchema } from '@/libs/commerce/marketplace-records';
import { AppError } from '@/libs/error/error';
import { ClientErrorCode } from '@/libs/error/error.codes';
import { ErrorCategory, ErrorService } from '@/libs/error/error.types';
import { stripImageMetadata } from '@/libs/image/stripImageMetadata';
import { Logger } from '@/libs/logger/logger';
import { toast } from '@/molecules/Toaster/toast';
import { setStoreSeller } from '@/test-utils/store-mode';
import { asInvalid, asOpaque } from '@/test-utils/type-assertions';
import { sellerStatusConfirmedAtToPublish, useMarketplaceShopSettings } from './useMarketplaceShopSettings';
import { marketplaceShopSettingsSchema } from './useMarketplaceShopSettings.types';

const OWNER = 'y'.repeat(52);
const OTHER_OWNER = 'b'.repeat(52);
const AVATAR_MEDIA_URL = `pubky://${OWNER}/pub/pubky.app/marketplace/v1/media/avatar_media_id`;
const BANNER_MEDIA_URL = `pubky://${OWNER}/pub/pubky.app/marketplace/v1/media/banner_media_id`;

const defaultSession = { id: 'session-owner-a' };

const authState = vi.hoisted(() => ({
  currentUserPubky: 'y'.repeat(52) as string | null,
  isLoggingOut: false,
  isRestoringSession: false,
  session: { id: 'session-owner-a' } as { id: string } | null,
  grantSessionRecordId: 'grant-a' as string | null,
  hostGeneration: null as string | null,
}));

vi.mock('@/stores/auth/auth.store', () => ({
  useAuthStore: Object.assign((selector: (state: typeof authState) => unknown) => selector(authState), {
    getState: () => authState,
  }),
}));

vi.mock('@/controllers/commerce/commerce', () => ({
  CommerceController: {
    getShop: vi.fn(),
    getOrFetchShop: vi.fn(),
    refreshShop: vi.fn(),
    commitUpsertShop: vi.fn(),
    commitCreateMedia: vi.fn(),
  },
}));

vi.mock('@/molecules/Toaster/toast', () => ({
  toast: vi.fn(),
}));

vi.mock('@/libs/image/stripImageMetadata', () => ({
  stripImageMetadata: vi.fn((file: File) => file),
}));

vi.mock('@/hooks/useMarketplaceMediaUrl/useMarketplaceMediaUrl', async () => {
  return await import('@/test/mocks/marketplace-media-hooks');
});

const publishedShop = {
  schemaVersion: 1 as const,
  recordType: 'shop' as const,
  ownerPubky: OWNER,
  revision: 3,
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: '2026-08-10T10:00:00.000Z',
  name: 'Satoshi Vintage',
  bio: 'Independent circular fashion.',
  location: { countryCode: 'US', region: 'NY' },
  shippingPolicy: 'Ships within three business days.',
  returnPolicy: 'Returns accepted within 30 days.',
  vacationMode: false,
  sellerStatus: 'private' as const,
  sellerStatusConfirmedAt: '2026-08-10T10:00:00.000Z',
};

function changeEvent(file: File): ChangeEvent<HTMLInputElement> {
  return asOpaque<ChangeEvent<HTMLInputElement>>({
    target: { files: [file] },
  });
}

function imageFile(name: string, bytes: number[] = [1, 2, 3]): File {
  const file = new File([new Uint8Array(bytes)], name, { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', {
    value: vi.fn(async () => new Uint8Array(bytes).buffer),
  });
  return file;
}

describe('useMarketplaceShopSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.currentUserPubky = OWNER;
    authState.isLoggingOut = false;
    authState.isRestoringSession = false;
    authState.session = defaultSession;
    authState.grantSessionRecordId = 'grant-a';
    authState.hostGeneration = null;
    vi.mocked(stripImageMetadata).mockImplementation(async (file: File) => file);
    const missing = new AppError({
      category: ErrorCategory.Client,
      code: ClientErrorCode.NOT_FOUND,
      message: 'No shop',
      service: ErrorService.Homeserver,
      operation: 'getOwnedResponse',
      context: { statusCode: 404 },
    });
    vi.mocked(CommerceController.getOrFetchShop).mockRejectedValue(missing);
    vi.mocked(CommerceController.refreshShop).mockRejectedValue(missing);
    vi.mocked(CommerceController.getShop).mockResolvedValue(null);
    vi.mocked(CommerceController.commitCreateMedia).mockResolvedValue(AVATAR_MEDIA_URL);
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: vi.fn((file: File) => `blob:${file.name}`),
        revokeObjectURL: vi.fn(),
      }),
    );
  });

  it('publishes versioned owner-signed shop policies for a first-time seller', async () => {
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.hasShop).toBe(false);

    act(() => {
      result.current.form.setValue('name', 'Satoshi Vintage');
      result.current.form.setValue('bio', 'Independent circular fashion.');
      result.current.form.setValue('countryCode', 'ch');
      result.current.form.setValue('shippingPolicy', 'Ships within a week.');
      result.current.form.setValue('returnPolicy', 'Returns within 14 days.');
      result.current.form.setValue('sellerStatus', 'private');
    });

    await act(() => result.current.submit());

    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerPubky: OWNER,
        revision: 1,
        sellerStatus: 'private',
        sellerStatusConfirmedAt: expect.any(String),
        name: 'Satoshi Vintage',
        avatarUrl: undefined,
        bannerUrl: undefined,
        location: { countryCode: 'CH', region: undefined },
        shippingPolicy: 'Ships within a week.',
        returnPolicy: 'Returns within 14 days.',
        vacationMode: false,
      }),
    );
    expect(CommerceController.commitCreateMedia).not.toHaveBeenCalled();
    expect(result.current.hasShop).toBe(true);
  });

  it('publishes an alias such as UK as its ISO code, so the region policy and the service see GB', async () => {
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.form.setValue('name', 'Satoshi Vintage');
      result.current.form.setValue('countryCode', 'uk');
      result.current.form.setValue('shippingPolicy', 'Ships within a week.');
      result.current.form.setValue('returnPolicy', 'Returns within 14 days.');
      result.current.form.setValue('sellerStatus', 'private');
    });
    await act(() => result.current.submit());

    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
      expect.objectContaining({ location: { countryCode: 'GB', region: undefined } }),
    );
  });

  it('refuses a country that is two letters but not a country, and publishes nothing', async () => {
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.form.setValue('name', 'Satoshi Vintage');
      result.current.form.setValue('countryCode', 'ZZ');
      result.current.form.setValue('shippingPolicy', 'Ships within a week.');
      result.current.form.setValue('returnPolicy', 'Returns within 14 days.');
      result.current.form.setValue('sellerStatus', 'private');
    });
    const succeeded = await act(() => result.current.submit());

    expect(succeeded).toBe(false);
    expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
    expect(result.current.form.getFieldState('countryCode').error?.message).toBe(
      '"ZZ" is not a country code. Use a two-letter code like CH or US.',
    );
  });

  it('refuses to publish a first shop until the seller has chosen a country and written the policies', async () => {
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.form.getValues()).toMatchObject({ countryCode: '', shippingPolicy: '', returnPolicy: '' });

    act(() => {
      result.current.form.setValue('name', 'Satoshi Vintage');
      result.current.form.setValue('sellerStatus', 'private');
    });
    const succeeded = await act(() => result.current.submit());

    expect(succeeded).toBe(false);
    expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
    expect(result.current.form.getFieldState('countryCode').error?.message).toBe('Country is required.');
    expect(result.current.form.getFieldState('shippingPolicy').error?.message).toBe('Shipping policy is required.');
    expect(result.current.form.getFieldState('returnPolicy').error?.message).toBe('Return policy is required.');
  });

  it('edits the published shop record network-first instead of restarting at revision 1', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));
    expect(result.current.form.getValues('name')).toBe('Satoshi Vintage');

    await act(() => result.current.submit());

    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
      expect.objectContaining({ revision: 4, createdAt: publishedShop.createdAt }),
    );
  });

  it('does not save a replacement shop after a failed read with no cache and can retry', async () => {
    vi.mocked(CommerceController.refreshShop).mockRejectedValue(new TypeError('offline'));
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.loadError).toBe(true);
    act(() => result.current.form.setValue('name', 'Replacement shop'));
    await act(async () => expect(await result.current.submit()).toBe(false));
    expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
    vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.loadError).toBe(false);
    expect(result.current.form.getValues('name')).toBe(publishedShop.name);
    expect(result.current.revision).toBe(3);
  });

  it('uses the current published revision even when an older record is cached', async () => {
    vi.mocked(CommerceController.getOrFetchShop).mockResolvedValue({
      ...publishedShop,
      revision: 1,
      name: 'Stale shop',
    });
    vi.mocked(CommerceController.getShop).mockResolvedValue({ record: { ...publishedShop, revision: 1 } } as never);
    vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.form.getValues('name')).toBe(publishedShop.name);
    await act(() => result.current.submit());
    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(expect.objectContaining({ revision: 4 }));
    expect(CommerceController.getOrFetchShop).not.toHaveBeenCalled();
  });

  it('round-trips unedited and unknown record members through a save (open-world records)', async () => {
    // transactionService is a real optional field this form does not edit;
    // futureField stands in for a member added by a newer writer. Both must
    // survive the read-modify-write untouched (social/v1 alignment).
    vi.mocked(CommerceController.refreshShop).mockResolvedValue({
      ...publishedShop,
      transactionService: 'https://service.example',
      futureField: { promo: true },
    } as never);

    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));
    await act(() => result.current.submit());

    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
      expect.objectContaining({
        transactionService: 'https://service.example',
        futureField: { promo: true },
        revision: 4,
      }),
    );
  });

  it('publishes the seller-set delivery periods and hydrates them back into the form', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue({
      ...publishedShop,
      deliveryAssumeDays: 5,
      autoCompleteDays: 30,
    });

    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));
    expect(result.current.form.getValues('deliveryAssumeDays')).toBe('5');
    expect(result.current.form.getValues('autoCompleteDays')).toBe('30');

    act(() => {
      result.current.form.setValue('deliveryAssumeDays', '7');
      result.current.form.setValue('autoCompleteDays', ' 21 ');
    });
    await act(() => result.current.submit());

    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
      expect.objectContaining({ deliveryAssumeDays: 7, autoCompleteDays: 21 }),
    );
  });

  it('publishes cleared periods as absent, not as the previously published values', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue({
      ...publishedShop,
      deliveryAssumeDays: 5,
      autoCompleteDays: 30,
    });

    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));
    act(() => {
      result.current.form.setValue('deliveryAssumeDays', '');
      result.current.form.setValue('autoCompleteDays', '');
    });
    await act(() => result.current.submit());

    const published = vi.mocked(CommerceController.commitUpsertShop).mock.calls[0]?.[0] as
      | CommerceShopRecord
      | undefined;
    expect(published?.deliveryAssumeDays).toBeUndefined();
    expect(published?.autoCompleteDays).toBeUndefined();
  });

  it('refuses periods outside 1 to 60 whole days and does not publish', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));

    for (const invalid of ['0', '61', '1.5', 'abc', '-3']) {
      act(() => result.current.form.setValue('deliveryAssumeDays', invalid));
      await act(async () => expect(await result.current.submit()).toBe(false));
    }
    act(() => {
      result.current.form.setValue('deliveryAssumeDays', '');
      result.current.form.setValue('autoCompleteDays', '99');
    });
    await act(async () => expect(await result.current.submit()).toBe(false));
    expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
    const parsed = marketplaceShopSettingsSchema.safeParse({
      ...result.current.form.getValues(),
      autoCompleteDays: '99',
    });
    expect(parsed.error?.issues[0]?.message).toContain('1 to 60');
  });

  it('publishes no shipsToCountries for a seller who leaves it empty, so the shop keeps shipping anywhere', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));
    expect(result.current.form.getValues('shipsToCountries')).toBe('');

    await act(() => result.current.submit());

    const published = vi.mocked(CommerceController.commitUpsertShop).mock.calls[0]?.[0] as CommerceShopRecord;
    expect(published.shipsToCountries).toBeUndefined();
    expect(JSON.parse(JSON.stringify(published))).not.toHaveProperty('shipsToCountries');
  });

  it('publishes the destination countries as normalized codes and hydrates them back', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue({ ...publishedShop, shipsToCountries: ['CH'] });
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));
    expect(result.current.form.getValues('shipsToCountries')).toBe('CH');

    act(() => result.current.form.setValue('shipsToCountries', ' ch, li li '));
    await act(() => result.current.submit());

    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
      expect.objectContaining({ shipsToCountries: ['CH', 'LI'], shippingPolicy: publishedShop.shippingPolicy }),
    );
  });

  it('publishes an alias as its canonical code, so UK buyers (GB) still match', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));

    act(() => result.current.form.setValue('shipsToCountries', 'UK, el'));
    await act(() => result.current.submit());

    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
      expect.objectContaining({ shipsToCountries: ['GB', 'GR'] }),
    );
  });

  it('flags an unusable published list as soon as it loads, so the seller can fix it', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue({ ...publishedShop, shipsToCountries: ['CHE'] });
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));

    expect(result.current.form.getValues('shipsToCountries')).toBe('CHE');
    await waitFor(() =>
      expect(result.current.form.getFieldState('shipsToCountries').error?.message).toBe(
        'Not a two-letter country code: CHE.',
      ),
    );
    await act(async () => expect(await result.current.submit()).toBe(false));
    expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
  });

  it('publishes a cleared destination list as absent', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue({ ...publishedShop, shipsToCountries: ['CH'] });
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));

    act(() => result.current.form.setValue('shipsToCountries', ''));
    await act(() => result.current.submit());

    const published = vi.mocked(CommerceController.commitUpsertShop).mock.calls[0]?.[0] as CommerceShopRecord;
    expect(published.shipsToCountries).toBeUndefined();
  });

  it('refuses unknown country codes and does not publish', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));

    act(() => result.current.form.setValue('shipsToCountries', 'CH, Switzerland'));
    await act(async () => expect(await result.current.submit()).toBe(false));

    expect(result.current.form.getFieldState('shipsToCountries').error?.message).toBe(
      'Not a two-letter country code: SWITZERLAND.',
    );
    expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
  });

  it('preserves cached settings but blocks saving when the homeserver is unreachable', async () => {
    vi.mocked(CommerceController.refreshShop).mockRejectedValue(new Error('offline'));
    vi.mocked(CommerceController.getShop).mockResolvedValue({ record: publishedShop } as never);

    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));

    expect(result.current.revision).toBe(3);
    expect(result.current.form.getValues('name')).toBe('Satoshi Vintage');
    expect(result.current.loadError).toBe(true);
    await act(async () => expect(await result.current.submit()).toBe(false));
    expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
  });

  it('uploads picked avatar and banner images and publishes their marketplace media URIs', async () => {
    vi.mocked(CommerceController.commitCreateMedia)
      .mockResolvedValueOnce(AVATAR_MEDIA_URL)
      .mockResolvedValueOnce(BANNER_MEDIA_URL);

    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.form.setValue('name', 'Satoshi Vintage');
      result.current.form.setValue('countryCode', 'ch');
      result.current.form.setValue('shippingPolicy', 'Ships within a week.');
      result.current.form.setValue('returnPolicy', 'Returns within 14 days.');
      result.current.form.setValue('sellerStatus', 'private');
      result.current.avatar.onInputChange(changeEvent(imageFile('avatar.png', [1, 2, 3])));
      result.current.banner.onInputChange(changeEvent(imageFile('banner.png', [4, 5, 6])));
    });
    expect(result.current.avatar.previewUrl).toBe('blob:avatar.png');
    expect(result.current.banner.previewUrl).toBe('blob:banner.png');

    await act(() => result.current.submit());

    expect(CommerceController.commitCreateMedia).toHaveBeenCalledTimes(2);
    expect(CommerceController.commitCreateMedia).toHaveBeenCalledWith(expect.any(String), new Uint8Array([1, 2, 3]), {
      expectedOwner: OWNER,
    });
    expect(CommerceController.commitCreateMedia).toHaveBeenCalledWith(expect.any(String), new Uint8Array([4, 5, 6]), {
      expectedOwner: OWNER,
    });
    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
      expect.objectContaining({ avatarUrl: AVATAR_MEDIA_URL, bannerUrl: BANNER_MEDIA_URL }),
    );
  });

  it('hydrates published shop images and republishes them without re-uploading bytes', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue({
      ...publishedShop,
      avatarUrl: AVATAR_MEDIA_URL,
      bannerUrl: BANNER_MEDIA_URL,
    });

    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));
    expect(result.current.avatar.previewUrl).toBe(
      `https://homeserver.example/pub/pubky.app/marketplace/v1/media/avatar_media_id?pubky-host=${OWNER}`,
    );
    expect(result.current.banner.previewUrl).toBe(
      `https://homeserver.example/pub/pubky.app/marketplace/v1/media/banner_media_id?pubky-host=${OWNER}`,
    );

    await act(() => result.current.submit());

    expect(CommerceController.commitCreateMedia).not.toHaveBeenCalled();
    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
      expect.objectContaining({ avatarUrl: AVATAR_MEDIA_URL, bannerUrl: BANNER_MEDIA_URL }),
    );
  });

  it('removes a published image so the next revision publishes without the field', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue({
      ...publishedShop,
      avatarUrl: AVATAR_MEDIA_URL,
      bannerUrl: BANNER_MEDIA_URL,
    });

    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));

    act(() => result.current.banner.remove());
    expect(result.current.banner.previewUrl).toBeNull();
    expect(result.current.banner.hasImage).toBe(false);

    await act(() => result.current.submit());

    expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
      expect.objectContaining({ avatarUrl: AVATAR_MEDIA_URL, bannerUrl: undefined }),
    );
  });

  describe('unsaved edits', () => {
    async function loadPublishedShop() {
      vi.mocked(CommerceController.refreshShop).mockResolvedValue({
        ...publishedShop,
        avatarUrl: AVATAR_MEDIA_URL,
        bannerUrl: BANNER_MEDIA_URL,
      });
      const hook = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(hook.result.current.hasShop).toBe(true));
      return hook;
    }

    it('is clean after the published shop loads, and while nothing has been typed', async () => {
      const { result } = await loadPublishedShop();
      expect(result.current.isDirty).toBe(false);
    });

    it('is clean for a new shop until the seller types, then dirty', async () => {
      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.isDirty).toBe(false);

      act(() => result.current.form.setValue('name', 'Satoshi Vintage', { shouldDirty: true }));

      expect(result.current.isDirty).toBe(true);
    });

    it('is dirty for a field edit and clean again once it is saved', async () => {
      const { result } = await loadPublishedShop();

      act(() => result.current.form.setValue('bio', 'A new description.', { shouldDirty: true }));
      expect(result.current.isDirty).toBe(true);

      await act(() => result.current.submit());

      expect(CommerceController.commitUpsertShop).toHaveBeenCalledOnce();
      expect(result.current.isDirty).toBe(false);
    });

    it('stays dirty when the save fails, so leaving still asks', async () => {
      const { result } = await loadPublishedShop();
      vi.mocked(CommerceController.commitUpsertShop).mockRejectedValueOnce(new Error('offline'));

      act(() => result.current.form.setValue('bio', 'A new description.', { shouldDirty: true }));
      await act(() => result.current.submit());

      expect(result.current.isDirty).toBe(true);
    });

    it('is dirty while a picked image or a removed image waits to be saved, and clean after the save', async () => {
      const { result } = await loadPublishedShop();

      act(() => result.current.avatar.onInputChange(changeEvent(imageFile('avatar.png'))));
      expect(result.current.isDirty).toBe(true);
      await act(() => result.current.submit());
      expect(result.current.isDirty).toBe(false);

      act(() => result.current.banner.remove());
      expect(result.current.isDirty).toBe(true);
      await act(() => result.current.submit());
      expect(result.current.isDirty).toBe(false);
    });

    it('stays dirty when the image uploaded but the shop record did not save', async () => {
      const { result } = await loadPublishedShop();
      vi.mocked(CommerceController.commitUpsertShop).mockRejectedValueOnce(new Error('offline'));
      vi.mocked(CommerceController.commitCreateMedia).mockResolvedValueOnce(BANNER_MEDIA_URL);

      act(() => result.current.avatar.onInputChange(changeEvent(imageFile('avatar.png'))));
      await act(() => result.current.submit());

      expect(CommerceController.commitCreateMedia).toHaveBeenCalledOnce();
      expect(result.current.isDirty).toBe(true);
    });
  });

  it('rejects non-image and oversized files without staging them', async () => {
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.avatar.onInputChange(changeEvent(new File(['x'], 'notes.txt', { type: 'text/plain' }))));
    expect(result.current.avatar.error).toBe('invalid-type');
    expect(result.current.avatar.hasImage).toBe(false);

    const oversized = imageFile('huge.png');
    Object.defineProperty(oversized, 'size', { value: IMAGE_MAX_RAW_SIZE + 1 });
    act(() => result.current.avatar.onInputChange(changeEvent(oversized)));
    expect(result.current.avatar.error).toBe('too-large');
    expect(result.current.avatar.hasImage).toBe(false);

    act(() => result.current.avatar.onInputChange(changeEvent(imageFile('ok.png'))));
    expect(result.current.avatar.error).toBeNull();
    expect(result.current.avatar.hasImage).toBe(true);
  });

  it('maps thrown sentinel image-upload failures to static copy', async () => {
    const { toast } = await import('@/molecules/Toaster/toast');
    const sentinel = 'SENTINEL_SERVER_TEXT_shop_settings';
    vi.mocked(CommerceController.commitCreateMedia).mockRejectedValue({
      name: 'AppError',
      code: 'INVALID_STATE',
      message: sentinel,
    });
    const errorSpy = vi.spyOn(Logger, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(Logger, 'warn').mockImplementation(() => {});

    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.form.setValue('name', 'Satoshi Vintage');
      result.current.form.setValue('countryCode', 'ch');
      result.current.form.setValue('shippingPolicy', 'Ships within a week.');
      result.current.form.setValue('returnPolicy', 'Returns within 14 days.');
      result.current.form.setValue('sellerStatus', 'private');
      result.current.avatar.onInputChange(changeEvent(imageFile('avatar.png')));
    });

    const succeeded = await act(() => result.current.submit());

    expect(succeeded).toBe(false);
    expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith({
      variant: 'error',
      description: expect.stringContaining('Could not upload the shop avatar image'),
    });
    expect(JSON.stringify(vi.mocked(toast).mock.calls)).not.toContain(sentinel);
    expect(JSON.stringify([...errorSpy.mock.calls, ...warnSpy.mock.calls])).not.toContain(sentinel);
    expect(typeof vi.mocked(toast).mock.calls.at(-1)?.[0]?.description).toBe('string');
  });

  describe('seller declaration (legal launch plan C1, C4)', () => {
    it('hydrates the declared status and publishes it back with its original confirmation', async () => {
      vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);
      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));
      expect(result.current.form.getValues('sellerStatus')).toBe('private');

      await act(() => result.current.submit());
      expect(CommerceController.commitUpsertShop).toHaveBeenCalledWith(
        expect.objectContaining({ sellerStatus: 'private', sellerStatusConfirmedAt: '2026-08-10T10:00:00.000Z' }),
      );
    });

    it('refuses a save with no declaration and does not publish', async () => {
      vi.mocked(CommerceController.refreshShop).mockResolvedValue({
        ...publishedShop,
        sellerStatus: undefined,
        sellerStatusConfirmedAt: undefined,
      });
      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));
      expect(result.current.form.getValues('sellerStatus')).toBe('');

      const succeeded = await act(() => result.current.submit());
      expect(succeeded).toBe(false);
      expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
      expect(result.current.form.getFieldState('sellerStatus').error?.message).toMatch(/Choose whether you sell/);
    });

    it('stamps the confirmation when the seller ticks it and drops it for a business', async () => {
      vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);
      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      act(() => result.current.form.setValue('confirmPrivateStatus', true));
      await act(() => result.current.submit());
      const confirmed = vi.mocked(CommerceController.commitUpsertShop).mock.calls[0]?.[0] as CommerceShopRecord;
      expect(confirmed.sellerStatusConfirmedAt).not.toBe('2026-08-10T10:00:00.000Z');
      expect(Date.parse(confirmed.sellerStatusConfirmedAt ?? '')).toBeGreaterThan(Date.parse('2026-08-10T10:00:00Z'));

      act(() => result.current.form.setValue('sellerStatus', 'trader'));
      await act(() => result.current.submit());
      const trader = vi.mocked(CommerceController.commitUpsertShop).mock.calls[1]?.[0] as CommerceShopRecord;
      expect(trader.sellerStatus).toBe('trader');
      expect(trader.sellerStatusConfirmedAt).toBeUndefined();
    });
  });

  describe('sellerStatusConfirmedAtToPublish', () => {
    const now = '2026-10-23T10:00:00.000Z';
    const earlier = '2026-09-01T10:00:00.000Z';

    it('stamps a first private declaration and a ticked confirmation, keeps an unchanged one, drops a business', () => {
      const base = {
        status: 'private',
        confirmed: false,
        previousStatus: 'private',
        previousConfirmedAt: earlier,
        now,
      };
      expect(sellerStatusConfirmedAtToPublish(base)).toBe(earlier);
      expect(sellerStatusConfirmedAtToPublish({ ...base, confirmed: true })).toBe(now);
      expect(sellerStatusConfirmedAtToPublish({ ...base, previousStatus: undefined })).toBe(now);
      expect(sellerStatusConfirmedAtToPublish({ ...base, previousStatus: 'trader' })).toBe(now);
      expect(sellerStatusConfirmedAtToPublish({ ...base, status: 'trader' })).toBeUndefined();
    });
  });

  it('publishes the seller-confirms-Bitcoin option as bitcoinConfirmation and hydrates it back', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));
    expect(result.current.form.getValues('confirmBitcoinPayments')).toBe(false);

    act(() => result.current.form.setValue('confirmBitcoinPayments', true));
    await act(() => result.current.submit());
    expect(CommerceController.commitUpsertShop).toHaveBeenLastCalledWith(
      expect.objectContaining({ bitcoinConfirmation: 'seller' }),
    );

    vi.mocked(CommerceController.refreshShop).mockResolvedValue({ ...publishedShop, bitcoinConfirmation: 'seller' });
    const reloaded = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(reloaded.result.current.hasShop).toBe(true));
    expect(reloaded.result.current.form.getValues('confirmBitcoinPayments')).toBe(true);
  });

  it('publishes the option absent when it is switched off, restoring the default', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue({ ...publishedShop, bitcoinConfirmation: 'seller' });
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));
    act(() => result.current.form.setValue('confirmBitcoinPayments', false));
    await act(() => result.current.submit());
    const published = vi.mocked(CommerceController.commitUpsertShop).mock.calls.at(-1)?.[0] as CommerceShopRecord;
    expect(published.bitcoinConfirmation).toBeUndefined();
  });

  it('reads an unrecognised bitcoinConfirmation value as the default', async () => {
    vi.mocked(CommerceController.refreshShop).mockResolvedValue(
      asInvalid<CommerceShopRecord>({ ...publishedShop, bitcoinConfirmation: 'paykit' }),
    );
    const { result } = renderHook(() => useMarketplaceShopSettings());
    await waitFor(() => expect(result.current.hasShop).toBe(true));
    expect(result.current.form.getValues('confirmBitcoinPayments')).toBe(false);
  });

  describe('Solo shop mode', () => {
    afterEach(() => {
      setStoreSeller(undefined);
    });

    it('saves a new shop with no seller declaration or policies and omits sellerStatus from the published record', async () => {
      setStoreSeller(OWNER);
      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      act(() => {
        result.current.form.setValue('name', 'Solo Shop');
        result.current.form.setValue('countryCode', 'US');
      });

      const succeeded = await act(() => result.current.submit());

      expect(succeeded).toBe(true);
      expect(CommerceController.commitUpsertShop).toHaveBeenCalledOnce();
      const published = vi.mocked(CommerceController.commitUpsertShop).mock.calls[0]?.[0] as CommerceShopRecord;
      expect(published.sellerStatus).toBeUndefined();
      expect(published.sellerStatusConfirmedAt).toBeUndefined();
      expect(published.shippingPolicy).toBe('');
      expect(published.returnPolicy).toBe('');
      expect(JSON.parse(JSON.stringify(published))).not.toHaveProperty('sellerStatus');
      expect(commerceShopRecordSchema.safeParse(published).success).toBe(true);
      expect(() => buildShop(OWNER, JSON.parse(JSON.stringify(published)))).not.toThrow();
    });

    it('saves an existing solo shop without sellerStatus instead of defaulting it to private', async () => {
      setStoreSeller(OWNER);
      vi.mocked(CommerceController.refreshShop).mockResolvedValue({
        ...publishedShop,
        shippingPolicy: '',
        returnPolicy: '',
        sellerStatus: undefined,
        sellerStatusConfirmedAt: undefined,
      });

      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      act(() => result.current.form.setValue('name', 'Updated Solo Shop'));
      const succeeded = await act(() => result.current.submit());

      expect(succeeded).toBe(true);
      const published = vi.mocked(CommerceController.commitUpsertShop).mock.calls[0]?.[0] as CommerceShopRecord;
      expect(published.name).toBe('Updated Solo Shop');
      expect(published.sellerStatus).toBeUndefined();
      expect(published.sellerStatusConfirmedAt).toBeUndefined();
    });

    it('still publishes an explicit seller declaration when a solo shop chooses one', async () => {
      setStoreSeller(OWNER);
      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      act(() => {
        result.current.form.setValue('name', 'Solo Shop');
        result.current.form.setValue('countryCode', 'CH');
        result.current.form.setValue('sellerStatus', 'trader');
      });

      const succeeded = await act(() => result.current.submit());

      expect(succeeded).toBe(true);
      const published = vi.mocked(CommerceController.commitUpsertShop).mock.calls[0]?.[0] as CommerceShopRecord;
      expect(published.sellerStatus).toBe('trader');
      expect(published.sellerStatusConfirmedAt).toBeUndefined();
    });

    it.each(['private', 'trader'] as const)(
      'clears a saved %s seller declaration, omits it on save, and reopens undeclared',
      async (initialStatus) => {
        setStoreSeller(OWNER);
        const existing: CommerceShopRecord = {
          ...publishedShop,
          sellerStatus: initialStatus,
          sellerStatusConfirmedAt: initialStatus === 'private' ? publishedShop.sellerStatusConfirmedAt : undefined,
        };
        vi.mocked(CommerceController.refreshShop).mockResolvedValue(existing);

        const { result, unmount } = renderHook(() => useMarketplaceShopSettings());
        await waitFor(() => expect(result.current.hasShop).toBe(true));
        expect(result.current.form.getValues('sellerStatus')).toBe(initialStatus);

        act(() => result.current.form.setValue('sellerStatus', '', { shouldDirty: true }));
        expect(result.current.isDirty).toBe(true);

        const succeeded = await act(() => result.current.submit());
        expect(succeeded).toBe(true);
        expect(result.current.isDirty).toBe(false);

        const published = vi.mocked(CommerceController.commitUpsertShop).mock.calls[0]?.[0] as CommerceShopRecord;
        const wire = JSON.parse(JSON.stringify(published)) as CommerceShopRecord;
        expect(published.sellerStatus).toBeUndefined();
        expect(published.sellerStatusConfirmedAt).toBeUndefined();
        expect(wire).not.toHaveProperty('sellerStatus');
        expect(wire).not.toHaveProperty('sellerStatusConfirmedAt');
        expect(commerceShopRecordSchema.safeParse(wire).success).toBe(true);
        expect(() => buildShop(OWNER, wire)).not.toThrow();

        unmount();
        vi.mocked(CommerceController.refreshShop).mockResolvedValue(wire);
        const reopened = renderHook(() => useMarketplaceShopSettings());
        await waitFor(() => expect(reopened.result.current.hasShop).toBe(true));
        expect(reopened.result.current.form.getValues('sellerStatus')).toBe('');
        expect(reopened.result.current.isDirty).toBe(false);
      },
    );

    it('stamps a fresh confirmation if a solo seller clears private, saves, and later re-selects private in the same session', async () => {
      setStoreSeller(OWNER);
      vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      act(() => result.current.form.setValue('sellerStatus', '', { shouldDirty: true }));
      expect(await act(() => result.current.submit())).toBe(true);

      act(() => result.current.form.setValue('sellerStatus', 'private', { shouldDirty: true }));
      expect(await act(() => result.current.submit())).toBe(true);

      const second = vi.mocked(CommerceController.commitUpsertShop).mock.calls[1]?.[0] as CommerceShopRecord;
      expect(second.sellerStatus).toBe('private');
      expect(second.sellerStatusConfirmedAt).not.toBe(publishedShop.sellerStatusConfirmedAt);
      expect(Date.parse(second.sellerStatusConfirmedAt ?? '')).toBeGreaterThan(
        Date.parse(publishedShop.sellerStatusConfirmedAt),
      );
      expect(result.current.isDirty).toBe(false);

      // Re-saving without changing sellerStatus keeps the newly stamped confirmation.
      act(() => result.current.form.setValue('bio', 'Updated bio', { shouldDirty: true }));
      expect(await act(() => result.current.submit())).toBe(true);
      const third = vi.mocked(CommerceController.commitUpsertShop).mock.calls[2]?.[0] as CommerceShopRecord;
      expect(third.sellerStatus).toBe('private');
      expect(third.sellerStatusConfirmedAt).toBe(second.sellerStatusConfirmedAt);
    });

    it('re-declares after reload from a cleared solo record and clears confirmPrivateStatus on subsequent saves', async () => {
      setStoreSeller(OWNER);
      vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

      const first = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(first.result.current.hasShop).toBe(true));

      act(() => first.result.current.form.setValue('sellerStatus', '', { shouldDirty: true }));
      expect(await act(() => first.result.current.submit())).toBe(true);
      const clearedWire = JSON.parse(
        JSON.stringify(vi.mocked(CommerceController.commitUpsertShop).mock.calls[0]?.[0]),
      ) as CommerceShopRecord;
      expect(clearedWire).not.toHaveProperty('sellerStatus');
      expect(clearedWire).not.toHaveProperty('sellerStatusConfirmedAt');
      first.unmount();

      vi.mocked(CommerceController.refreshShop).mockResolvedValue(clearedWire);
      const reloaded = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(reloaded.result.current.hasShop).toBe(true));
      expect(reloaded.result.current.form.getValues('sellerStatus')).toBe('');

      act(() => {
        reloaded.result.current.form.setValue('sellerStatus', 'private', { shouldDirty: true });
        reloaded.result.current.form.setValue('confirmPrivateStatus', true, { shouldDirty: true });
      });
      expect(await act(() => reloaded.result.current.submit())).toBe(true);
      expect(reloaded.result.current.form.getValues('confirmPrivateStatus')).toBe(false);
      expect(reloaded.result.current.isDirty).toBe(false);

      const redeclared = vi.mocked(CommerceController.commitUpsertShop).mock.calls[1]?.[0] as CommerceShopRecord;
      expect(redeclared.sellerStatus).toBe('private');
      expect(redeclared.sellerStatusConfirmedAt).toBeTruthy();

      act(() => reloaded.result.current.form.setValue('bio', 'After re-declare', { shouldDirty: true }));
      expect(await act(() => reloaded.result.current.submit())).toBe(true);
      const followUp = vi.mocked(CommerceController.commitUpsertShop).mock.calls[2]?.[0] as CommerceShopRecord;
      expect(followUp.sellerStatusConfirmedAt).toBe(redeclared.sellerStatusConfirmedAt);
    });
  });

  describe('Market mode requirements with existing records', () => {
    afterEach(() => {
      setStoreSeller(undefined);
    });

    it('rejects saving an existing undeclared shop with blank policies until all Market fields are filled', async () => {
      setStoreSeller(undefined);
      vi.mocked(CommerceController.refreshShop).mockResolvedValue({
        ...publishedShop,
        shippingPolicy: '',
        returnPolicy: '',
        sellerStatus: undefined,
        sellerStatusConfirmedAt: undefined,
      });

      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      const blocked = await act(() => result.current.submit());
      expect(blocked).toBe(false);
      expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
      expect(result.current.form.getFieldState('shippingPolicy').error?.message).toBe('Shipping policy is required.');
      expect(result.current.form.getFieldState('returnPolicy').error?.message).toBe('Return policy is required.');
      expect(result.current.form.getFieldState('sellerStatus').error?.message).toMatch(/Choose whether you sell/);

      act(() => {
        result.current.form.setValue('shippingPolicy', 'Ships in 3 days.');
        result.current.form.setValue('returnPolicy', 'Returns in 14 days.');
        result.current.form.setValue('sellerStatus', 'private');
      });
      const succeeded = await act(() => result.current.submit());
      expect(succeeded).toBe(true);
      expect(CommerceController.commitUpsertShop).toHaveBeenCalledOnce();
      const published = vi.mocked(CommerceController.commitUpsertShop).mock.calls[0]?.[0] as CommerceShopRecord;
      expect(published.sellerStatus).toBe('private');
      expect(published.sellerStatusConfirmedAt).toBeTruthy();
    });

    it('rejects clearing sellerStatus or policies on an existing declared shop in Market mode', async () => {
      setStoreSeller(undefined);
      vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      act(() => {
        result.current.form.setValue('sellerStatus', '', { shouldDirty: true });
        result.current.form.setValue('shippingPolicy', '', { shouldDirty: true });
        result.current.form.setValue('returnPolicy', '', { shouldDirty: true });
      });

      const blocked = await act(() => result.current.submit());
      expect(blocked).toBe(false);
      expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
      expect(result.current.form.getFieldState('sellerStatus').error?.message).toMatch(/Choose whether you sell/);
      expect(result.current.form.getFieldState('shippingPolicy').error?.message).toBe('Shipping policy is required.');
      expect(result.current.form.getFieldState('returnPolicy').error?.message).toBe('Return policy is required.');
    });
  });

  describe('post-save ownership and navigation guards', () => {
    afterEach(() => {
      setStoreSeller(undefined);
    });

    it('drops stale post-save state updates and toasts when the active account switches mid-save', async () => {
      setStoreSeller(OWNER);
      const ownerRecord = { ...publishedShop, futureField: 'owner-a-only' } as CommerceShopRecord & {
        futureField: string;
      };
      const missing = new AppError({
        category: ErrorCategory.Client,
        code: ClientErrorCode.NOT_FOUND,
        message: 'No shop',
        service: ErrorService.Homeserver,
        operation: 'getOwnedResponse',
        context: { statusCode: 404 },
      });
      vi.mocked(CommerceController.refreshShop).mockImplementation(async (pubky) => {
        if (pubky === OWNER) return ownerRecord;
        throw missing;
      });

      let resolveSave!: () => void;
      vi.mocked(CommerceController.commitUpsertShop).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSave = resolve;
          }),
      );

      const { result, rerender } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      act(() => result.current.form.setValue('sellerStatus', '', { shouldDirty: true }));
      let submitPromise!: Promise<boolean>;
      act(() => {
        submitPromise = result.current.submit();
      });
      await waitFor(() => expect(CommerceController.commitUpsertShop).toHaveBeenCalledTimes(1));

      // Switch to OTHER_OWNER (who has no shop) while OWNER's save is still in flight.
      authState.currentUserPubky = OTHER_OWNER;
      rerender();
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.hasShop).toBe(false);
      expect(result.current.revision).toBe(0);
      expect(result.current.form.getValues('name')).toBe('');

      let submitResult = true;
      await act(async () => {
        resolveSave();
        submitResult = await submitPromise;
      });

      expect(submitResult).toBe(false);
      expect(toast).not.toHaveBeenCalled();
      expect(result.current.hasShop).toBe(false);
      expect(result.current.revision).toBe(0);
      expect(result.current.form.getValues('name')).toBe('');

      // OTHER_OWNER saving their own shop must not inherit OWNER's open-world fields or revision.
      vi.mocked(CommerceController.commitUpsertShop).mockResolvedValueOnce(undefined);
      act(() => {
        result.current.form.setValue('name', 'Owner B Shop');
        result.current.form.setValue('countryCode', 'CH');
      });
      expect(await act(() => result.current.submit())).toBe(true);
      const secondCall = vi.mocked(CommerceController.commitUpsertShop).mock.calls[1]?.[0] as CommerceShopRecord & {
        futureField?: string;
      };
      expect(secondCall.ownerPubky).toBe(OTHER_OWNER);
      expect(secondCall.revision).toBe(1);
      expect(secondCall.futureField).toBeUndefined();
      expect(secondCall.createdAt).not.toBe(publishedShop.createdAt);
    });

    it('clears previous owner shop state on account switch to a 404 account even without an in-flight save', async () => {
      const ownerRecord = { ...publishedShop, futureField: 'owner-a-only' } as CommerceShopRecord & {
        futureField: string;
      };
      const missing = new AppError({
        category: ErrorCategory.Client,
        code: ClientErrorCode.NOT_FOUND,
        message: 'No shop',
        service: ErrorService.Homeserver,
        operation: 'getOwnedResponse',
        context: { statusCode: 404 },
      });
      vi.mocked(CommerceController.refreshShop).mockImplementation(async (pubky) => {
        if (pubky === OWNER) return ownerRecord;
        throw missing;
      });

      const { result, rerender } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));
      expect(result.current.form.getValues('name')).toBe('Satoshi Vintage');

      authState.currentUserPubky = OTHER_OWNER;
      rerender();
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(result.current.hasShop).toBe(false);
      expect(result.current.revision).toBe(0);
      expect(result.current.form.getValues('name')).toBe('');
      expect(result.current.isDirty).toBe(false);
    });

    it('drops stale post-save state updates and toasts when logging out mid-save', async () => {
      setStoreSeller(OWNER);
      vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

      let resolveSave!: () => void;
      vi.mocked(CommerceController.commitUpsertShop).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSave = resolve;
          }),
      );

      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      act(() => result.current.form.setValue('sellerStatus', '', { shouldDirty: true }));
      let submitPromise!: Promise<boolean>;
      act(() => {
        submitPromise = result.current.submit();
      });
      await waitFor(() => expect(CommerceController.commitUpsertShop).toHaveBeenCalledTimes(1));

      authState.isLoggingOut = true;
      let submitResult = true;
      await act(async () => {
        resolveSave();
        submitResult = await submitPromise;
      });

      expect(submitResult).toBe(false);
      expect(toast).not.toHaveBeenCalled();
    });

    it('does not toast or report success if the hook unmounts (navigation away) mid-save', async () => {
      setStoreSeller(OWNER);
      vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

      let resolveSave!: () => void;
      vi.mocked(CommerceController.commitUpsertShop).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSave = resolve;
          }),
      );

      const { result, unmount } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      act(() => result.current.form.setValue('sellerStatus', '', { shouldDirty: true }));
      let submitPromise!: Promise<boolean>;
      act(() => {
        submitPromise = result.current.submit();
      });
      await waitFor(() => expect(CommerceController.commitUpsertShop).toHaveBeenCalledTimes(1));

      unmount();

      let submitResult = true;
      await act(async () => {
        resolveSave();
        submitResult = await submitPromise;
      });

      expect(submitResult).toBe(false);
      expect(toast).not.toHaveBeenCalled();
    });

    it('drops stale post-save state updates if reload() runs while a save is in flight', async () => {
      setStoreSeller(OWNER);
      const newerServerShop: CommerceShopRecord = {
        ...publishedShop,
        revision: 7,
        name: 'Server Newer Name',
        sellerStatus: 'trader',
        sellerStatusConfirmedAt: undefined,
      };
      vi.mocked(CommerceController.refreshShop)
        .mockResolvedValueOnce(publishedShop)
        .mockResolvedValueOnce(newerServerShop);

      let resolveSave!: () => void;
      vi.mocked(CommerceController.commitUpsertShop).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSave = resolve;
          }),
      );

      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      act(() => result.current.form.setValue('sellerStatus', '', { shouldDirty: true }));
      let submitPromise!: Promise<boolean>;
      act(() => {
        submitPromise = result.current.submit();
      });
      await waitFor(() => expect(CommerceController.commitUpsertShop).toHaveBeenCalledTimes(1));

      act(() => result.current.reload());
      await waitFor(() => expect(result.current.revision).toBe(7));

      let submitResult = true;
      await act(async () => {
        resolveSave();
        submitResult = await submitPromise;
      });

      expect(submitResult).toBe(false);
      expect(toast).not.toHaveBeenCalled();
      expect(result.current.isSaving).toBe(false);
      expect(result.current.revision).toBe(7);
      expect(result.current.form.getValues('name')).toBe('Server Newer Name');
      expect(result.current.form.getValues('sellerStatus')).toBe('trader');

      // Same-owner reload must permit a subsequent save.
      vi.mocked(CommerceController.commitUpsertShop).mockResolvedValueOnce(undefined);
      act(() => result.current.form.setValue('bio', 'Saved after reload', { shouldDirty: true }));
      expect(await act(() => result.current.submit())).toBe(true);
      expect(CommerceController.commitUpsertShop).toHaveBeenCalledTimes(2);
      expect(result.current.revision).toBe(8);
      expect(result.current.isSaving).toBe(false);
    });

    it('permits a newer save after same-owner reload without stale save completion unlocking the newer save', async () => {
      setStoreSeller(OWNER);
      const newerServerShop: CommerceShopRecord = {
        ...publishedShop,
        revision: 7,
        name: 'Reloaded Shop',
      };
      vi.mocked(CommerceController.refreshShop)
        .mockResolvedValueOnce(publishedShop)
        .mockResolvedValueOnce(newerServerShop);

      let resolveFirstSave!: () => void;
      let resolveSecondSave!: () => void;
      vi.mocked(CommerceController.commitUpsertShop)
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveFirstSave = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveSecondSave = resolve;
            }),
        );

      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      // Start Save #1.
      act(() => result.current.form.setValue('bio', 'First save', { shouldDirty: true }));
      let firstSavePromise!: Promise<boolean>;
      act(() => {
        firstSavePromise = result.current.submit();
      });
      await waitFor(() => expect(CommerceController.commitUpsertShop).toHaveBeenCalledTimes(1));
      expect(result.current.isSaving).toBe(true);

      // Same-owner reload mid-save clears isSaving and loads revision 7.
      act(() => result.current.reload());
      await waitFor(() => expect(result.current.revision).toBe(7));
      expect(result.current.isSaving).toBe(false);

      // Start Save #2 BEFORE stale Save #1 settles.
      act(() => result.current.form.setValue('bio', 'Second save', { shouldDirty: true }));
      let secondSavePromise!: Promise<boolean>;
      act(() => {
        secondSavePromise = result.current.submit();
      });
      await waitFor(() => expect(CommerceController.commitUpsertShop).toHaveBeenCalledTimes(2));
      expect(result.current.isSaving).toBe(true);

      // Stale Save #1 settles now: it MUST NOT unlock Save #2 or clobber Save #2's state.
      let firstResult = true;
      await act(async () => {
        resolveFirstSave();
        firstResult = await firstSavePromise;
      });
      expect(firstResult).toBe(false);
      expect(result.current.isSaving).toBe(true);
      expect(toast).not.toHaveBeenCalled();
      expect(result.current.revision).toBe(7);

      // A concurrent third save while Save #2 is still in flight must remain blocked.
      expect(await act(() => result.current.submit())).toBe(false);
      expect(CommerceController.commitUpsertShop).toHaveBeenCalledTimes(2);

      // Save #2 finishes cleanly and unlocks isSaving.
      let secondResult = false;
      await act(async () => {
        resolveSecondSave();
        secondResult = await secondSavePromise;
      });
      expect(secondResult).toBe(true);
      expect(result.current.isSaving).toBe(false);
      expect(result.current.revision).toBe(8);
      expect(toast).toHaveBeenCalledTimes(1);
    });

    it('keeps a newer save locked and suppresses stale error toasts when a superseded save rejects after same-owner reload', async () => {
      setStoreSeller(OWNER);
      const newerServerShop: CommerceShopRecord = {
        ...publishedShop,
        revision: 9,
        name: 'Reloaded Shop',
      };
      vi.mocked(CommerceController.refreshShop)
        .mockResolvedValueOnce(publishedShop)
        .mockResolvedValueOnce(newerServerShop);

      let rejectFirstSave!: (error: Error) => void;
      let resolveSecondSave!: () => void;
      vi.mocked(CommerceController.commitUpsertShop)
        .mockImplementationOnce(
          () =>
            new Promise<void>((_, reject) => {
              rejectFirstSave = reject;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveSecondSave = resolve;
            }),
        );

      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      act(() => result.current.form.setValue('bio', 'First save', { shouldDirty: true }));
      let firstSavePromise!: Promise<boolean>;
      act(() => {
        firstSavePromise = result.current.submit();
      });
      await waitFor(() => expect(CommerceController.commitUpsertShop).toHaveBeenCalledTimes(1));

      act(() => result.current.reload());
      await waitFor(() => expect(result.current.revision).toBe(9));
      expect(result.current.isSaving).toBe(false);

      act(() => result.current.form.setValue('bio', 'Second save', { shouldDirty: true }));
      let secondSavePromise!: Promise<boolean>;
      act(() => {
        secondSavePromise = result.current.submit();
      });
      await waitFor(() => expect(CommerceController.commitUpsertShop).toHaveBeenCalledTimes(2));
      expect(result.current.isSaving).toBe(true);

      let firstResult = true;
      await act(async () => {
        rejectFirstSave(new Error('stale failure'));
        firstResult = await firstSavePromise;
      });
      expect(firstResult).toBe(false);
      expect(result.current.isSaving).toBe(true);
      expect(toast).not.toHaveBeenCalled();

      let secondResult = false;
      await act(async () => {
        resolveSecondSave();
        secondResult = await secondSavePromise;
      });
      expect(secondResult).toBe(true);
      expect(result.current.isSaving).toBe(false);
      expect(result.current.revision).toBe(10);
      expect(toast).toHaveBeenCalledTimes(1);
    });

    it('aborts pending media upload before commitCreateMedia when the account switches during stripImageMetadata', async () => {
      setStoreSeller(OWNER);
      vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

      let resolveSanitize!: (file: File) => void;
      vi.mocked(stripImageMetadata).mockImplementationOnce(
        () =>
          new Promise<File>((resolve) => {
            resolveSanitize = resolve;
          }),
      );

      const { result, rerender } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      const avatarFile = imageFile('owner-a-avatar.png', [9, 8, 7]);
      act(() => result.current.avatar.onInputChange(changeEvent(avatarFile)));

      let submitPromise!: Promise<boolean>;
      act(() => {
        submitPromise = result.current.submit();
      });
      await waitFor(() => expect(stripImageMetadata).toHaveBeenCalledTimes(1));

      // Account switches to OTHER_OWNER while stripImageMetadata is still pending.
      authState.currentUserPubky = OTHER_OWNER;
      authState.session = { id: 'session-owner-b' };
      rerender();

      let submitResult = true;
      await act(async () => {
        resolveSanitize(avatarFile);
        submitResult = await submitPromise;
      });

      expect(submitResult).toBe(false);
      expect(CommerceController.commitCreateMedia).not.toHaveBeenCalled();
      expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
      expect(toast).not.toHaveBeenCalled();
    });

    it('aborts pending media upload before commitCreateMedia when unmounted during stripImageMetadata', async () => {
      setStoreSeller(OWNER);
      vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

      let resolveSanitize!: (file: File) => void;
      vi.mocked(stripImageMetadata).mockImplementationOnce(
        () =>
          new Promise<File>((resolve) => {
            resolveSanitize = resolve;
          }),
      );

      const { result, unmount } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      const avatarFile = imageFile('avatar.png', [1, 2, 3]);
      act(() => result.current.avatar.onInputChange(changeEvent(avatarFile)));

      let submitPromise!: Promise<boolean>;
      act(() => {
        submitPromise = result.current.submit();
      });
      await waitFor(() => expect(stripImageMetadata).toHaveBeenCalledTimes(1));

      unmount();

      let submitResult = true;
      await act(async () => {
        resolveSanitize(avatarFile);
        submitResult = await submitPromise;
      });

      expect(submitResult).toBe(false);
      expect(CommerceController.commitCreateMedia).not.toHaveBeenCalled();
      expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
      expect(toast).not.toHaveBeenCalled();
    });

    it('synchronously invalidates a same-owner removed image slot during sanitization and upload in claimed Solo mode', async () => {
      setStoreSeller(OWNER);
      vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

      // Case 1: removing the pending slot while stripImageMetadata is in flight aborts before commitCreateMedia.
      let resolveSanitize!: (file: File) => void;
      vi.mocked(stripImageMetadata).mockImplementationOnce(
        () =>
          new Promise<File>((resolve) => {
            resolveSanitize = resolve;
          }),
      );

      const { result } = renderHook(() => useMarketplaceShopSettings());
      await waitFor(() => expect(result.current.hasShop).toBe(true));

      const discardedFile = imageFile('discarded.png', [3, 3, 3]);
      act(() => result.current.avatar.onInputChange(changeEvent(discardedFile)));

      let firstSubmit!: Promise<boolean>;
      act(() => {
        firstSubmit = result.current.submit();
      });
      await waitFor(() => expect(stripImageMetadata).toHaveBeenCalledTimes(1));

      act(() => result.current.avatar.remove());
      expect(result.current.avatar.hasImage).toBe(false);

      let firstResult = true;
      await act(async () => {
        resolveSanitize(discardedFile);
        firstResult = await firstSubmit;
      });
      expect(firstResult).toBe(false);
      expect(CommerceController.commitCreateMedia).not.toHaveBeenCalled();
      expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
      expect(result.current.avatar.hasImage).toBe(false);
      expect(result.current.isSaving).toBe(false);

      // Case 2: removing the slot while commitCreateMedia is in flight prevents stale setExisting(url) from resurrecting it.
      let resolveUpload!: (url: string) => void;
      vi.mocked(CommerceController.commitCreateMedia).mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveUpload = resolve;
          }),
      );

      const secondFile = imageFile('removed-mid-upload.png', [4, 4, 4]);
      act(() => result.current.avatar.onInputChange(changeEvent(secondFile)));

      let secondSubmit!: Promise<boolean>;
      act(() => {
        secondSubmit = result.current.submit();
      });
      await waitFor(() => expect(CommerceController.commitCreateMedia).toHaveBeenCalledTimes(1));

      // Remove and immediately resolve in the same tick (before passive effects flush) to prove synchronous slotGenerationRef fence.
      let secondResult = true;
      await act(async () => {
        result.current.avatar.remove();
        resolveUpload(AVATAR_MEDIA_URL);
        secondResult = await secondSubmit;
      });

      expect(secondResult).toBe(false);
      expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
      expect(result.current.avatar.hasImage).toBe(false);
      expect(result.current.avatar.previewUrl).toBeNull();
    });

    it.each(['auth-scope', 'auth-epoch', 'session-rotation'] as const)(
      'aborts pending media and shop writes when captured authority changes via %s before publish',
      async (reason) => {
        setStoreSeller(OWNER);
        vi.mocked(CommerceController.refreshShop).mockResolvedValue(publishedShop);

        let resolveSanitize!: (file: File) => void;
        vi.mocked(stripImageMetadata).mockImplementationOnce(
          () =>
            new Promise<File>((resolve) => {
              resolveSanitize = resolve;
            }),
        );

        const { result } = renderHook(() => useMarketplaceShopSettings());
        await waitFor(() => expect(result.current.hasShop).toBe(true));

        const avatarFile = imageFile('avatar.png', [5, 6, 7]);
        act(() => result.current.avatar.onInputChange(changeEvent(avatarFile)));

        let submitPromise!: Promise<boolean>;
        act(() => {
          submitPromise = result.current.submit();
        });
        await waitFor(() => expect(stripImageMetadata).toHaveBeenCalledTimes(1));

        if (reason === 'auth-scope') endAuthScope();
        if (reason === 'auth-epoch') bumpAuthEpoch();
        if (reason === 'session-rotation') authState.session = { id: 'rotated-session' };

        let submitResult = true;
        await act(async () => {
          resolveSanitize(avatarFile);
          submitResult = await submitPromise;
        });

        expect(submitResult).toBe(false);
        expect(CommerceController.commitCreateMedia).not.toHaveBeenCalled();
        expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
        expect(toast).not.toHaveBeenCalled();
        expect(result.current.isSaving).toBe(false);
      },
    );

    it('aborts pending media/shop writes and stale loads after route navigation before unmount', async () => {
      const originalPathname = window.location.pathname;
      try {
        window.history.replaceState({}, '', '/marketplace/my-shop');
        setStoreSeller(OWNER);
        vi.mocked(CommerceController.refreshShop).mockResolvedValueOnce(publishedShop);

        let resolveSanitize!: (file: File) => void;
        vi.mocked(stripImageMetadata).mockImplementationOnce(
          () =>
            new Promise<File>((resolve) => {
              resolveSanitize = resolve;
            }),
        );

        const { result } = renderHook(() => useMarketplaceShopSettings());
        await waitFor(() => expect(result.current.hasShop).toBe(true));

        const avatarFile = imageFile('avatar.png', [2, 4, 6]);
        act(() => result.current.avatar.onInputChange(changeEvent(avatarFile)));

        let submitPromise!: Promise<boolean>;
        act(() => {
          submitPromise = result.current.submit();
        });
        await waitFor(() => expect(stripImageMetadata).toHaveBeenCalledTimes(1));

        // Client-side navigation changes pathname before unmount runs.
        window.history.pushState({}, '', '/marketplace/dashboard');

        let submitResult = true;
        await act(async () => {
          resolveSanitize(avatarFile);
          submitResult = await submitPromise;
        });

        expect(submitResult).toBe(false);
        expect(CommerceController.commitCreateMedia).not.toHaveBeenCalled();
        expect(CommerceController.commitUpsertShop).not.toHaveBeenCalled();
        expect(toast).not.toHaveBeenCalled();

        // Stale refreshShop resolution after route navigation does not hydrate new state.
        window.history.replaceState({}, '', '/marketplace/my-shop');
        let resolveRefresh!: (record: CommerceShopRecord) => void;
        vi.mocked(CommerceController.refreshShop).mockImplementationOnce(
          () =>
            new Promise<CommerceShopRecord>((resolve) => {
              resolveRefresh = resolve;
            }),
        );
        act(() => result.current.reload());
        window.history.pushState({}, '', '/marketplace/orders');
        await act(async () => {
          resolveRefresh({ ...publishedShop, revision: 99, name: 'Stale Navigated Shop' });
          await Promise.resolve();
        });
        expect(result.current.revision).toBe(3);
        expect(result.current.form.getValues('name')).toBe('Satoshi Vintage');
      } finally {
        window.history.replaceState({}, '', originalPathname);
      }
    });
  });
});
