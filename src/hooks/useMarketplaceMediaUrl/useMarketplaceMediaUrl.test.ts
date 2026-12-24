import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileController } from '@/controllers/file/file';
import { MarketplaceMediaService } from '@/core/services/commerce/marketplace-media';
import {
  clearMarketplaceMediaCache,
  resolveMarketplaceMediaUrlAsync,
  resolveProfileImageUrlAsync,
  useMarketplaceFirstMediaUrl,
  useMarketplaceFirstMediaUrls,
  useMarketplaceMediaUrl,
  useMarketplaceMediaUrls,
  useProfileImageUrl,
} from './useMarketplaceMediaUrl';

vi.mock('@/core/services/commerce/marketplace-media', () => ({
  MarketplaceMediaService: {
    getOwnerHomeserver: vi.fn(),
    fetchMedia: vi.fn(),
    fetchProfileImage: vi.fn(),
  },
}));

vi.mock('@/config/network', () => ({
  getHomeserver: vi.fn(() => 'configured-homeserver'),
  getHomeserverUrl: vi.fn(() => 'https://configured.example'),
}));

const owner = 'y'.repeat(52);
const otherOwner = 'b'.repeat(52);
const mediaUri = `pubky://${owner}/pub/pubky.app/marketplace/v1/media/image`;
const otherMediaUri = `pubky://${otherOwner}/pub/pubky.app/marketplace/v1/media/image`;

describe('marketplace media resolution', () => {
  beforeEach(() => {
    clearMarketplaceMediaCache();
    vi.clearAllMocks();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:marketplace-media');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  it('answers one entry per media item the moment the list grows, before the new items resolve', () => {
    // A listing whose cached record had one photo, then a fresh record with three (the seller added two).
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockReturnValue(new Promise(() => {}));
    const { result, rerender } = renderHook(({ uris }) => useMarketplaceMediaUrls(uris), {
      initialProps: { uris: [mediaUri] as readonly string[] },
    });

    rerender({ uris: [mediaUri, `${mediaUri}-2`, `${mediaUri}-3`] });

    expect(result.current).toHaveLength(3);
    expect(result.current.every((url) => url === null || typeof url === 'string')).toBe(true);
  });

  it('uses the direct URL for an owner on the configured homeserver', async () => {
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('configured-homeserver');

    await expect(resolveMarketplaceMediaUrlAsync(mediaUri)).resolves.toContain(`pubky-host=${owner}`);
    expect(MarketplaceMediaService.fetchMedia).not.toHaveBeenCalled();
  });

  it('fetches another owner through the SDK and returns an object URL', async () => {
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia).mockResolvedValue(new Blob(['media']));

    await expect(resolveMarketplaceMediaUrlAsync(otherMediaUri)).resolves.toBe('blob:marketplace-media');
    expect(MarketplaceMediaService.fetchMedia).toHaveBeenCalledTimes(1);
  });

  it('returns null when the owner has no homeserver record', async () => {
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue(null);

    await expect(resolveMarketplaceMediaUrlAsync(otherMediaUri)).resolves.toBeNull();
  });

  it('re-resolves a missing owner after the negative owner-cache TTL but keeps positive entries', async () => {
    vi.useFakeTimers();
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver)
      .mockResolvedValueOnce(null)
      .mockResolvedValue('configured-homeserver');

    await expect(resolveMarketplaceMediaUrlAsync(otherMediaUri)).resolves.toBeNull();
    vi.advanceTimersByTime(30 * 1000 + 1);
    await expect(resolveMarketplaceMediaUrlAsync(otherMediaUri)).resolves.toContain(`pubky-host=${otherOwner}`);
    expect(MarketplaceMediaService.getOwnerHomeserver).toHaveBeenCalledTimes(2);

    clearMarketplaceMediaCache();
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('configured-homeserver');
    await resolveMarketplaceMediaUrlAsync(otherMediaUri);
    vi.advanceTimersByTime(30 * 1000 + 1);
    await resolveMarketplaceMediaUrlAsync(otherMediaUri);
    expect(MarketplaceMediaService.getOwnerHomeserver).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it('deduplicates concurrent SDK requests', async () => {
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia).mockResolvedValue(new Blob(['media']));

    await Promise.all([resolveMarketplaceMediaUrlAsync(otherMediaUri), resolveMarketplaceMediaUrlAsync(otherMediaUri)]);
    expect(MarketplaceMediaService.getOwnerHomeserver).toHaveBeenCalledTimes(1);
    expect(MarketplaceMediaService.fetchMedia).toHaveBeenCalledTimes(1);
  });

  it('does not retry failed media fetches during the negative-cache TTL', async () => {
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia).mockRejectedValue(new Error('fetch failed'));

    await expect(resolveMarketplaceMediaUrlAsync(otherMediaUri)).rejects.toThrow('fetch failed');
    await expect(resolveMarketplaceMediaUrlAsync(otherMediaUri)).resolves.toBeNull();
    expect(MarketplaceMediaService.fetchMedia).toHaveBeenCalledTimes(1);
  });

  it('evicts the oldest owner cache entry at the size limit', async () => {
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('configured-homeserver');
    const alphabet = 'ybndrfg8ejkmcpqxot1uwisza345h769';

    for (let index = 0; index < 101; index += 1) {
      const currentOwner = `${alphabet[Math.floor(index / alphabet.length)]}${alphabet[index % alphabet.length]}${'y'.repeat(50)}`;
      await resolveMarketplaceMediaUrlAsync(`pubky://${currentOwner}/pub/pubky.app/marketplace/v1/media/image`);
    }

    await resolveMarketplaceMediaUrlAsync(`pubky://${'yy' + 'y'.repeat(50)}/pub/pubky.app/marketplace/v1/media/image`);
    expect(MarketplaceMediaService.getOwnerHomeserver).toHaveBeenCalledTimes(102);
  });

  it('expires cached owner media after the TTL', async () => {
    vi.useFakeTimers();
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia).mockResolvedValue(new Blob(['media']));

    await resolveMarketplaceMediaUrlAsync(otherMediaUri);
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    await resolveMarketplaceMediaUrlAsync(otherMediaUri);

    expect(MarketplaceMediaService.fetchMedia).toHaveBeenCalledTimes(2);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:marketplace-media');
    vi.useRealTimers();
  });

  it('does not revoke a blob URL while a hook still renders it after the cache TTL', async () => {
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia).mockResolvedValue(new Blob(['media']));

    const { result, unmount } = renderHook(() => useMarketplaceMediaUrl(otherMediaUri));
    await waitFor(() => expect(result.current).toBe('blob:marketplace-media'));

    vi.useFakeTimers();
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    expect(result.current).toBe('blob:marketplace-media');

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:marketplace-media');
    vi.useRealTimers();
  });

  it('revokes the previous blob URL only after the hook replaces or unmounts it and the cache no longer holds it', async () => {
    let blobSeq = 0;
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:marketplace-media-${++blobSeq}`);
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia).mockResolvedValue(new Blob(['media']));

    const replacementUri = `pubky://${otherOwner}/pub/pubky.app/marketplace/v1/media/other`;
    const { result, rerender, unmount } = renderHook(({ uri }: { uri: string }) => useMarketplaceMediaUrl(uri), {
      initialProps: { uri: otherMediaUri },
    });
    await waitFor(() => expect(result.current).toBe('blob:marketplace-media-1'));

    rerender({ uri: replacementUri });
    await waitFor(() => expect(result.current).toBe('blob:marketplace-media-2'));
    // The previous URL remains cached until TTL, so replacing the rendered URI
    // must not revoke it while another resolve could still reuse the cache.
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();

    vi.useFakeTimers();
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    await resolveMarketplaceMediaUrlAsync(otherMediaUri);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:marketplace-media-1');
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:marketplace-media-2');

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:marketplace-media-2');
    vi.useRealTimers();
  });

  it('useMarketplaceFirstMediaUrl resolves only photo #1 without downloading secondary photos', async () => {
    let blobSeq = 0;
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:first-${++blobSeq}`);
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia).mockResolvedValue(new Blob(['media']));

    const uris = [`${otherMediaUri}-1`, `${otherMediaUri}-2`, `${otherMediaUri}-3`];
    const { result } = renderHook(() => useMarketplaceFirstMediaUrl(uris));

    await waitFor(() => expect(result.current).toBe('blob:first-1'));
    expect(MarketplaceMediaService.fetchMedia).toHaveBeenCalledTimes(1);
    expect(MarketplaceMediaService.fetchMedia).toHaveBeenCalledWith(`${otherMediaUri}-1`);
  });

  it('useMarketplaceFirstMediaUrl falls back to photo #2 when photo #1 fails', async () => {
    let blobSeq = 0;
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:fallback-${++blobSeq}`);
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia)
      .mockRejectedValueOnce(new Error('broken photo #1'))
      .mockResolvedValueOnce(new Blob(['media']));

    const uris = [`${otherMediaUri}-1`, `${otherMediaUri}-2`, `${otherMediaUri}-3`];
    const { result } = renderHook(() => useMarketplaceFirstMediaUrl(uris));

    await waitFor(() => expect(result.current).toBe('blob:fallback-1'));
    expect(MarketplaceMediaService.fetchMedia).toHaveBeenCalledTimes(2);
    expect(MarketplaceMediaService.fetchMedia).toHaveBeenNthCalledWith(1, `${otherMediaUri}-1`);
    expect(MarketplaceMediaService.fetchMedia).toHaveBeenNthCalledWith(2, `${otherMediaUri}-2`);
  });

  it('useMarketplaceMediaUrls isolates a single broken photo instead of blanking the whole gallery', async () => {
    let blobSeq = 0;
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:gallery-${++blobSeq}`);
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia).mockImplementation(async (uri: string) => {
      if (uri.endsWith('-2')) throw new Error('corrupt secondary photo');
      return new Blob(['media']);
    });

    const uris = [`${otherMediaUri}-1`, `${otherMediaUri}-2`, `${otherMediaUri}-3`];
    const { result } = renderHook(() => useMarketplaceMediaUrls(uris));

    await waitFor(() => expect(result.current).toEqual(['blob:gallery-1', null, 'blob:gallery-2']));
  });

  it('useMarketplaceFirstMediaUrls resolves lazily per item and isolates broken photos across cart groups', async () => {
    let blobSeq = 0;
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:cart-${++blobSeq}`);
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia).mockImplementation(async (uri: string) => {
      if (uri.endsWith('-b1')) throw new Error('broken primary');
      return new Blob(['media']);
    });

    const groups = [
      [`${otherMediaUri}-a1`, `${otherMediaUri}-a2`, `${otherMediaUri}-a3`],
      [`${otherMediaUri}-b1`, `${otherMediaUri}-b2`, `${otherMediaUri}-b3`],
    ];
    const { result } = renderHook(() => useMarketplaceFirstMediaUrls(groups));

    await waitFor(() => expect(result.current).toEqual(['blob:cart-1', 'blob:cart-2']));
    // Group A fetched only a1; Group B failed b1 and fell back to b2 (never fetched a2, a3, or b3).
    expect(MarketplaceMediaService.fetchMedia).toHaveBeenCalledTimes(3);
    expect(vi.mocked(MarketplaceMediaService.fetchMedia).mock.calls.map(([uri]) => uri)).toEqual([
      `${otherMediaUri}-a1`,
      `${otherMediaUri}-b1`,
      `${otherMediaUri}-b2`,
    ]);
  });

  it('stops sequential fallback downloads immediately when unmounted mid-flight', async () => {
    let rejectFirst!: (err: unknown) => void;
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchMedia)
      .mockImplementationOnce(
        () =>
          new Promise<Blob>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockResolvedValue(new Blob(['media']));

    const uris = [`${otherMediaUri}-u1`, `${otherMediaUri}-u2`, `${otherMediaUri}-u3`];
    const { unmount } = renderHook(() => useMarketplaceFirstMediaUrl(uris));
    await waitFor(() => expect(MarketplaceMediaService.fetchMedia).toHaveBeenCalledTimes(1));

    unmount();
    rejectFirst(new Error('first failed after unmount'));
    await Promise.resolve();
    await Promise.resolve();

    // Must not start downloading photo #2 or #3 after unmount.
    expect(MarketplaceMediaService.fetchMedia).toHaveBeenCalledTimes(1);
  });
});

describe('profile image resolution', () => {
  const fileUri = `pubky://${owner}/pub/pubky.app/files/0034A0X7NJ52G`;
  const blobUri = `pubky://${owner}/pub/pubky.app/blobs/0034A0X7NJ52H`;

  beforeEach(() => {
    clearMarketplaceMediaCache();
    vi.clearAllMocks();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:profile-image');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  it("addresses the file record's blob directly on the configured homeserver", async () => {
    const recordRead = vi.spyOn(FileController, 'fetchProfileImageBlobUri').mockResolvedValue(blobUri);
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('configured-homeserver');

    await expect(resolveProfileImageUrlAsync(fileUri)).resolves.toBe(
      `https://configured.example/pub/pubky.app/blobs/0034A0X7NJ52H?pubky-host=${owner}`,
    );
    expect(recordRead).toHaveBeenCalledWith(fileUri);
    expect(MarketplaceMediaService.fetchProfileImage).not.toHaveBeenCalled();
  });

  it('fetches a blob on another homeserver into an object URL, once', async () => {
    const recordRead = vi.spyOn(FileController, 'fetchProfileImageBlobUri').mockResolvedValue(blobUri);
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchProfileImage).mockResolvedValue(new Blob(['avatar']));

    const { result } = renderHook(() => useProfileImageUrl(fileUri));
    await waitFor(() => expect(result.current).toBe('blob:profile-image'));
    await expect(resolveProfileImageUrlAsync(fileUri)).resolves.toBe('blob:profile-image');

    expect(MarketplaceMediaService.fetchProfileImage).toHaveBeenCalledWith(blobUri);
    expect(recordRead).toHaveBeenCalledTimes(1);
  });

  it('shows no image for a record without an image blob, an unresolved owner or a non-file URI', async () => {
    vi.spyOn(FileController, 'fetchProfileImageBlobUri').mockResolvedValue(null);
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('configured-homeserver');
    await expect(resolveProfileImageUrlAsync(fileUri)).resolves.toBeNull();

    clearMarketplaceMediaCache();
    vi.spyOn(FileController, 'fetchProfileImageBlobUri').mockResolvedValue(blobUri);
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue(null);
    await expect(resolveProfileImageUrlAsync(fileUri)).resolves.toBeNull();

    await expect(resolveProfileImageUrlAsync(blobUri)).resolves.toBeNull();
    await expect(resolveProfileImageUrlAsync('https://cdn.example/avatar')).resolves.toBeNull();
    const { result } = renderHook(() => useProfileImageUrl(null));
    expect(result.current).toBeNull();
  });

  it('clears the previous resolved avatar immediately when switching fileUri without flashing stale media', async () => {
    const secondOwner = 'z'.repeat(52);
    const secondFileUri = `pubky://${secondOwner}/pub/pubky.app/files/0034A0X7NJ52Z`;
    const secondBlobUri = `pubky://${secondOwner}/pub/pubky.app/blobs/0034A0X7NJ52Y`;
    let resolveSecond: ((blob: Blob) => void) | undefined;
    vi.spyOn(FileController, 'fetchProfileImageBlobUri').mockImplementation(async (uri) =>
      uri === fileUri ? blobUri : secondBlobUri,
    );
    vi.mocked(MarketplaceMediaService.getOwnerHomeserver).mockResolvedValue('other-homeserver');
    vi.mocked(MarketplaceMediaService.fetchProfileImage)
      .mockResolvedValueOnce(new Blob(['avatar-a']))
      .mockImplementationOnce(
        () =>
          new Promise<Blob>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:avatar-a').mockReturnValueOnce('blob:avatar-b');

    const { result, rerender } = renderHook(({ uri }) => useProfileImageUrl(uri), {
      initialProps: { uri: fileUri as string | null },
    });
    await waitFor(() => expect(result.current).toBe('blob:avatar-a'));

    rerender({ uri: secondFileUri });
    expect(result.current).toBeNull();

    await waitFor(() => expect(resolveSecond).toBeTypeOf('function'));
    expect(result.current).toBeNull();
    resolveSecond?.(new Blob(['avatar-b']));
    await waitFor(() => expect(result.current).toBe('blob:avatar-b'));
  });
});
