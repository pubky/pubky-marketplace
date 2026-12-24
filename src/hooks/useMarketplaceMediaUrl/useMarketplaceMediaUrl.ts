'use client';

import { type MutableRefObject, useEffect, useRef, useState } from 'react';
import { getHomeserver, getHomeserverUrl } from '@/config/network';
import { CommerceController } from '@/controllers/commerce/commerce';
import { FileController } from '@/controllers/file/file';
import {
  getMarketplaceMediaOwner,
  getProfileImageFileOwner,
  isValidMarketplaceMediaUri,
  resolveMarketplaceMediaUrl,
  resolveProfileImageBlobUrl,
} from '@/libs/commerce/media-url';

const OWNER_CACHE_TTL_MS = 5 * 60 * 1000;
const NEGATIVE_MEDIA_CACHE_TTL_MS = 30 * 1000;
const OWNER_CACHE_LIMIT = 100;
const MEDIA_CACHE_LIMIT = 100;

type CacheEntry = { value: string | null; expiresAt: number };

const ownerCache = new Map<string, CacheEntry>();
const ownerRequests = new Map<string, Promise<string | null>>();
const mediaCache = new Map<string, CacheEntry>();
const mediaRequests = new Map<string, Promise<string | null>>();
/** Live `<img>` / hook holders of a blob URL. Revoke only when this hits 0 and the cache dropped the URL. */
const blobUrlRefs = new Map<string, number>();

function useLatest<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}

function isBlobUrl(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.startsWith('blob:');
}

function retainBlobUrl(url: string | null | undefined): void {
  if (!isBlobUrl(url)) return;
  blobUrlRefs.set(url, (blobUrlRefs.get(url) ?? 0) + 1);
}

function mediaCacheHolds(url: string): boolean {
  const now = Date.now();
  for (const entry of mediaCache.values()) {
    if (entry.value === url && entry.expiresAt > now) return true;
  }
  return false;
}

function maybeRevokeOrphanBlobUrl(url: string | null | undefined): void {
  if (!isBlobUrl(url)) return;
  if ((blobUrlRefs.get(url) ?? 0) > 0) return;
  if (mediaCacheHolds(url)) return;
  URL.revokeObjectURL(url);
}

function releaseBlobUrl(url: string | null | undefined): void {
  if (!isBlobUrl(url)) return;
  const next = (blobUrlRefs.get(url) ?? 0) - 1;
  if (next > 0) {
    blobUrlRefs.set(url, next);
    return;
  }
  blobUrlRefs.delete(url);
  maybeRevokeOrphanBlobUrl(url);
}

function useRetainedBlobUrls(urls: readonly (string | null)[]): void {
  const key = urls.map((url) => url ?? '').join('\u0000');
  useEffect(() => {
    for (const url of urls) retainBlobUrl(url);
    return () => {
      for (const url of urls) releaseBlobUrl(url);
    };
    // `urls` is rebuilt each render; `key` is the identity of the blob set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

function getCached(cache: Map<string, CacheEntry>, key: string): string | null | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    maybeRevokeOrphanBlobUrl(entry.value);
    return undefined;
  }
  return entry.value;
}

function cacheMedia(uri: string, value: string | null): void {
  const previous = mediaCache.get(uri)?.value;
  mediaCache.set(uri, {
    value,
    expiresAt: Date.now() + (value === null ? NEGATIVE_MEDIA_CACHE_TTL_MS : OWNER_CACHE_TTL_MS),
  });
  if (previous && previous !== value) maybeRevokeOrphanBlobUrl(previous);
  while (mediaCache.size > MEDIA_CACHE_LIMIT) {
    const oldestUri = mediaCache.keys().next().value;
    if (!oldestUri) return;
    const oldest = mediaCache.get(oldestUri)?.value;
    mediaCache.delete(oldestUri);
    maybeRevokeOrphanBlobUrl(oldest);
  }
}

async function getOwnerHomeserver(owner: string): Promise<string | null> {
  const cached = getCached(ownerCache, owner);
  if (cached !== undefined) return cached;

  const existing = ownerRequests.get(owner);
  if (existing) return await existing;

  const request = CommerceController.getMarketplaceMediaOwnerHomeserver(owner)
    .then((homeserver) => {
      ownerCache.set(owner, {
        value: homeserver,
        expiresAt: Date.now() + (homeserver === null ? NEGATIVE_MEDIA_CACHE_TTL_MS : OWNER_CACHE_TTL_MS),
      });
      while (ownerCache.size > OWNER_CACHE_LIMIT) {
        const oldestOwner = ownerCache.keys().next().value;
        if (!oldestOwner) break;
        ownerCache.delete(oldestOwner);
      }
      return homeserver;
    })
    .finally(() => ownerRequests.delete(owner));
  ownerRequests.set(owner, request);
  return await request;
}

export async function resolveMarketplaceMediaUrlAsync(uri: string): Promise<string | null> {
  if (uri.startsWith('http://') || uri.startsWith('https://')) return uri;
  const owner = getMarketplaceMediaOwner(uri);
  if (!owner) return null;
  if (!isValidMarketplaceMediaUri(uri)) return null;

  const cached = getCached(mediaCache, uri);
  if (cached !== undefined) return cached;
  const existing = mediaRequests.get(uri);
  if (existing) return await existing;

  const request = getOwnerHomeserver(owner)
    .then(async (ownerHomeserver) => {
      if (!ownerHomeserver) {
        cacheMedia(uri, null);
        return null;
      }

      if (ownerHomeserver === getHomeserver()) {
        const url = resolveMarketplaceMediaUrl(uri, getHomeserverUrl());
        cacheMedia(uri, url);
        return url;
      }

      const blob = await CommerceController.fetchMarketplaceMedia(uri);
      const objectUrl = URL.createObjectURL(blob);
      cacheMedia(uri, objectUrl);
      return objectUrl;
    })
    .catch((error) => {
      cacheMedia(uri, null);
      throw error;
    })
    .finally(() => mediaRequests.delete(uri));
  mediaRequests.set(uri, request);
  return await request;
}

/**
 * A profile image (`profile.json` `image`, a Pubky App file record URI) as a URL the browser can
 * load, read from the owner's homeserver where the Nexus CDN avatar is not available (a store): the
 * record's image blob, addressed directly on the configured homeserver and fetched into an object URL
 * from any other.
 */
export async function resolveProfileImageUrlAsync(fileUri: string): Promise<string | null> {
  const owner = getProfileImageFileOwner(fileUri);
  if (!owner) return null;

  const cached = getCached(mediaCache, fileUri);
  if (cached !== undefined) return cached;
  const existing = mediaRequests.get(fileUri);
  if (existing) return await existing;

  const request = Promise.all([FileController.fetchProfileImageBlobUri(fileUri), getOwnerHomeserver(owner)])
    .then(async ([blobUri, ownerHomeserver]) => {
      if (!blobUri || !ownerHomeserver) {
        cacheMedia(fileUri, null);
        return null;
      }

      if (ownerHomeserver === getHomeserver()) {
        const url = resolveProfileImageBlobUrl(blobUri, getHomeserverUrl());
        cacheMedia(fileUri, url);
        return url;
      }

      const blob = await FileController.fetchProfileImage(blobUri);
      const objectUrl = URL.createObjectURL(blob);
      cacheMedia(fileUri, objectUrl);
      return objectUrl;
    })
    .catch((error) => {
      cacheMedia(fileUri, null);
      throw error;
    })
    .finally(() => mediaRequests.delete(fileUri));
  mediaRequests.set(fileUri, request);
  return await request;
}

export function useMarketplaceMediaUrl(uri: string | null | undefined): string | null {
  return useResolvedMediaUrl(uri, getSynchronousMediaUrl, resolveMarketplaceMediaUrlAsync);
}

/** {@link resolveProfileImageUrlAsync} as a hook; null while it resolves and for no image. */
export function useProfileImageUrl(fileUri: string | null | undefined): string | null {
  return useResolvedMediaUrl(fileUri, (uri) => getCached(mediaCache, uri) ?? null, resolveProfileImageUrlAsync);
}

function useResolvedMediaUrl(
  uri: string | null | undefined,
  getSynchronous: (uri: string) => string | null,
  resolve: (uri: string) => Promise<string | null>,
): string | null {
  const uriKey = uri ?? '';
  const synchronousUrl = uri ? getSynchronous(uri) : null;
  const [resolved, setResolved] = useState<{ key: string; url: string | null }>(() => ({
    key: uriKey,
    url: synchronousUrl,
  }));
  const url = resolved.key === uriKey ? resolved.url : synchronousUrl;
  useRetainedBlobUrls([url]);
  const resolveRef = useLatest(resolve);

  useEffect(() => {
    const currentUri = uriKey || null;
    if (!currentUri) {
      setResolved((prev) => (prev.key === '' && prev.url === null ? prev : { key: '', url: null }));
      return;
    }

    let active = true;
    void resolveRef
      .current(currentUri)
      .then((resolvedUrl) => {
        if (active) {
          setResolved((prev) =>
            prev.key === uriKey && prev.url === resolvedUrl ? prev : { key: uriKey, url: resolvedUrl },
          );
        }
      })
      .catch(() => {
        if (active) {
          setResolved((prev) => (prev.key === uriKey && prev.url === null ? prev : { key: uriKey, url: null }));
        }
      });

    return () => {
      active = false;
    };
  }, [uriKey, resolveRef]);

  return url;
}

async function resolveFirstMarketplaceMediaUrlAsync(
  uris: readonly string[],
  isActive: () => boolean = () => true,
): Promise<string | null> {
  for (const uri of uris) {
    if (!isActive()) return null;
    try {
      const resolved = await resolveMarketplaceMediaUrlAsync(uri);
      if (!isActive()) return null;
      if (resolved !== null) return resolved;
    } catch {
      // Fall back to the next candidate URI when an earlier photo fails to resolve.
    }
  }
  return null;
}

function getFirstSynchronousMediaUrl(uris: readonly string[]): string | null {
  for (const uri of uris) {
    const resolved = getSynchronousMediaUrl(uri);
    if (resolved !== null) return resolved;
  }
  return null;
}

export function useMarketplaceFirstMediaUrl(uris: readonly string[]): string | null {
  const urisKey = uris.join('\u0000');
  const urisRef = useLatest(uris);
  const synchronousUrl = getFirstSynchronousMediaUrl(uris);
  const [resolved, setResolved] = useState<{ key: string; url: string | null }>(() => ({
    key: urisKey,
    url: synchronousUrl,
  }));
  const url = resolved.key === urisKey ? resolved.url : synchronousUrl;
  useRetainedBlobUrls([url]);

  useEffect(() => {
    const urisSnapshot = urisRef.current;
    let active = true;
    if (urisSnapshot.length === 0) {
      setResolved((prev) => (prev.key === urisKey && prev.url === null ? prev : { key: urisKey, url: null }));
      return;
    }

    void resolveFirstMarketplaceMediaUrlAsync(urisSnapshot, () => active).then((resolvedUrl) => {
      if (active) {
        setResolved((prev) =>
          prev.key === urisKey && prev.url === resolvedUrl ? prev : { key: urisKey, url: resolvedUrl },
        );
      }
    });

    return () => {
      active = false;
    };
  }, [urisKey, urisRef]);

  return url;
}

export function useMarketplaceMediaUrls(uris: readonly string[]): readonly (string | null)[] {
  const urisKey = uris.join('\u0000');
  const urisRef = useLatest(uris);
  // Resolved URLs belong to the list they were resolved for. Until the effect resolves a changed list
  // (a seller added photos), answer from the new list itself, so a caller never reads past the end.
  const [resolved, setResolved] = useState<{ key: string; urls: readonly (string | null)[] }>(() => ({
    key: urisKey,
    urls: uris.map(getSynchronousMediaUrl),
  }));
  const urls = resolved.key === urisKey ? resolved.urls : uris.map(getSynchronousMediaUrl);
  useRetainedBlobUrls(urls);

  useEffect(() => {
    const urisSnapshot = urisRef.current;
    let active = true;
    void Promise.allSettled(urisSnapshot.map((uri) => resolveMarketplaceMediaUrlAsync(uri))).then((results) => {
      if (!active) return;
      const resolvedUrls = results.map((result) => (result.status === 'fulfilled' ? result.value : null));
      setResolved({ key: urisKey, urls: resolvedUrls });
    });

    return () => {
      active = false;
    };
  }, [urisKey, urisRef]);

  return urls;
}

export function useMarketplaceFirstMediaUrls(uris: readonly (readonly string[])[]): readonly (string | null)[] {
  const groupsKey = uris.map((group) => group.join('\u0000')).join('\u0001');
  const urisRef = useLatest(uris);
  const [resolved, setResolved] = useState<{ key: string; urls: readonly (string | null)[] }>(() => ({
    key: groupsKey,
    urls: uris.map(getFirstSynchronousMediaUrl),
  }));
  const urls = resolved.key === groupsKey ? resolved.urls : uris.map(getFirstSynchronousMediaUrl);
  useRetainedBlobUrls(urls);

  useEffect(() => {
    const groupsSnapshot = urisRef.current;
    let active = true;
    void Promise.allSettled(
      groupsSnapshot.map((group) => resolveFirstMarketplaceMediaUrlAsync(group, () => active)),
    ).then((results) => {
      if (!active) return;
      const resolvedUrls = results.map((result) => (result.status === 'fulfilled' ? result.value : null));
      setResolved({ key: groupsKey, urls: resolvedUrls });
    });

    return () => {
      active = false;
    };
  }, [groupsKey, urisRef]);

  return urls;
}

function isDirectUrl(uri: string): boolean {
  return uri.startsWith('http://') || uri.startsWith('https://');
}

function getSynchronousMediaUrl(uri: string): string | null {
  if (isDirectUrl(uri)) return uri;
  const owner = getMarketplaceMediaOwner(uri);
  if (!owner) return null;
  if (!isValidMarketplaceMediaUri(uri)) return null;
  const ownerHomeserver = getCached(ownerCache, owner);
  if (ownerHomeserver !== getHomeserver()) return null;
  return resolveMarketplaceMediaUrl(uri, getHomeserverUrl());
}

export function clearMarketplaceMediaCache(): void {
  for (const entry of mediaCache.values()) {
    if (entry.value?.startsWith('blob:')) URL.revokeObjectURL(entry.value);
  }
  for (const url of blobUrlRefs.keys()) {
    if (!mediaCacheHolds(url)) URL.revokeObjectURL(url);
  }
  blobUrlRefs.clear();
  ownerCache.clear();
  ownerRequests.clear();
  mediaRequests.clear();
  mediaCache.clear();
}
