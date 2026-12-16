import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@/libs/logger/logger';
import { createCommerceListingFixture, createCommerceShopFixture } from '@/test/fixtures/commerce/commerce';
import { asOpaque } from '@/test-utils/type-assertions';

const { timeoutMock, resizeMock, pngMock, toBufferMock, pubkyClientFetchMock } = vi.hoisted(() => ({
  timeoutMock: vi.fn(),
  resizeMock: vi.fn(),
  pngMock: vi.fn(),
  toBufferMock: vi.fn<() => Promise<Buffer>>(() => Promise.resolve(Buffer.from('png'))),
  pubkyClientFetchMock: vi.fn(),
}));

vi.mock('sharp', () => ({
  default: vi.fn(() => {
    const pipeline = {
      timeout: timeoutMock.mockImplementation(() => pipeline),
      resize: resizeMock.mockImplementation(() => pipeline),
      png: pngMock.mockImplementation(() => pipeline),
      toBuffer: toBufferMock,
    };
    return pipeline;
  }),
}));

vi.mock('@synonymdev/pubky', () => ({
  Client: class {
    fetch = pubkyClientFetchMock;
  },
  resolvePubky: vi.fn((url: string) => `https://resolved.example/${url}`),
}));

vi.mock('./ogImageResponse', () => ({
  ogImageResponse: vi.fn(
    (_element: unknown, headers: Record<string, string>) => new Response('og', { status: 200, headers }),
  ),
}));

const {
  fetchImageAsDataUri,
  fetchImageAsDataUriResult,
  OG_IMAGE_DECODE_TIMEOUT_SECONDS,
  OG_IMAGE_MAX_BYTES,
  OG_IMAGE_MAX_INPUT_PIXELS,
  OG_SHARP_MAX_CONCURRENCY,
  resetOgImageDecodeStateForTests,
} = await import('./ogData');
const {
  fetchOgMediaAsDataUri,
  fetchOgMediaResult,
  MEDIA_FETCH_TIMEOUT_MS,
  OG_COMMERCE_CACHE_HEADERS,
  OG_NO_STORE_CACHE_HEADERS,
  resetOgCommerceCacheForTests,
} = await import('./ogCommerceData');
const { renderListingOg } = await import('./renderListingOg');
const { renderShopOg } = await import('./renderShopOg');

describe('fetchImageAsDataUri', () => {
  afterEach(() => {
    resetOgCommerceCacheForTests();
    resetOgImageDecodeStateForTests();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.useRealTimers();
    pubkyClientFetchMock.mockReset();
    toBufferMock.mockImplementation(() => Promise.resolve(Buffer.from('png')));
  });

  it('returns null for a nullish / empty url without fetching', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(await fetchImageAsDataUri(null)).toBeNull();
    expect(await fetchImageAsDataUri(undefined)).toBeNull();
    expect(await fetchImageAsDataUri('')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns null when the response is not ok', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 404 }));
    expect(await fetchImageAsDataUri('https://cdn.test/a.webp')).toBeNull();
  });

  it('returns null when the content-type is not an image', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );
    expect(await fetchImageAsDataUri('https://cdn.test/a.webp')).toBeNull();
  });

  it('returns null when the fetch throws', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    expect(await fetchImageAsDataUri('https://cdn.test/a.webp')).toBeNull();
  });

  it('rejects an oversized declared body without reading it', async () => {
    const getReader = vi.fn(() => {
      throw new Error('body must not be read');
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      asOpaque<Response>({
        ok: true,
        headers: new Headers({
          'Content-Type': 'image/png',
          'Content-Length': String(OG_IMAGE_MAX_BYTES + 1),
        }),
        body: { getReader },
      }),
    );

    await expect(fetchImageAsDataUri('https://cdn.test/oversized.png')).resolves.toBeNull();
    expect(getReader).not.toHaveBeenCalled();
  });

  it('stops reading an oversized chunked body without a content length', async () => {
    let readCount = 0;
    let cancelled = false;
    const reader = {
      read: vi.fn(async () => {
        readCount += 1;
        return readCount === 1
          ? { done: false, value: new Uint8Array(OG_IMAGE_MAX_BYTES + 1) }
          : { done: true, value: undefined };
      }),
      cancel: vi.fn(async () => {
        cancelled = true;
      }),
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      asOpaque<Response>({
        ok: true,
        headers: new Headers({ 'Content-Type': 'image/png' }),
        body: { getReader: () => reader },
      }),
    );

    await expect(fetchImageAsDataUri('https://cdn.test/chunked.png')).resolves.toBeNull();
    expect(readCount).toBe(1);
    expect(reader.read).toHaveBeenCalledTimes(1);
    expect(cancelled).toBe(true);
  });

  it.each(['garbage', '-1'])('streams a body when content length is %s', async (contentLength) => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, { status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': contentLength } }),
    );

    await expect(fetchImageAsDataUri('https://cdn.test/streamed.png')).resolves.toMatch(/^data:image\/png;base64,/);
    expect(vi.mocked(sharp)).toHaveBeenCalledTimes(1);
  });

  it('accepts exactly the streamed cap and rejects one byte over it', async () => {
    const makeResponse = (totalBytes: number, cancel: () => Promise<void>) => {
      const chunkSize = 1024 * 1024;
      let emitted = 0;
      const stream = new ReadableStream({
        pull(controller) {
          const chunk = Math.min(chunkSize, totalBytes - emitted);
          emitted += chunk;
          controller.enqueue(new Uint8Array(chunk));
          if (emitted === totalBytes) controller.close();
        },
      });
      const reader = stream.getReader();
      vi.spyOn(reader, 'cancel').mockImplementation(cancel);
      return asOpaque<Response>({
        ok: true,
        headers: new Headers({ 'Content-Type': 'image/png' }),
        body: { getReader: () => reader },
      });
    };
    const loggerWarn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    fetchMock.mockResolvedValueOnce(
      makeResponse(
        OG_IMAGE_MAX_BYTES,
        vi.fn(async () => undefined),
      ),
    );
    await expect(fetchImageAsDataUri('https://cdn.test/exact-stream.png')).resolves.toMatch(/^data:image\/png;base64,/);

    const sharpCallsBeforeOverCap = vi.mocked(sharp).mock.calls.length;
    const warningsBeforeOverCap = loggerWarn.mock.calls.length;
    const cancel = vi.fn(async () => undefined);
    fetchMock.mockResolvedValueOnce(makeResponse(OG_IMAGE_MAX_BYTES + 1, cancel));
    await expect(fetchImageAsDataUri('https://cdn.test/over-stream.png')).resolves.toBeNull();
    expect(loggerWarn).toHaveBeenCalledTimes(warningsBeforeOverCap + 1);
    expect(loggerWarn).toHaveBeenCalledWith(
      '[ogData] Rejected oversized image body for OG',
      expect.objectContaining({ maxBytes: OG_IMAGE_MAX_BYTES }),
    );
    expect(vi.mocked(sharp)).toHaveBeenCalledTimes(sharpCallsBeforeOverCap);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('swallows a rejecting cancel on the over-cap path', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1024 * 1024));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });
    const reader = stream.getReader();
    const rejection = Promise.reject(new Error('cancel failed'));
    const rejectionCatch = vi.spyOn(rejection, 'catch');
    rejection.then(undefined, () => undefined);
    const cancel = vi.spyOn(reader, 'cancel').mockImplementation(() => rejection);
    const loggerWarn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        asOpaque<Response>({
          ok: true,
          headers: new Headers({ 'Content-Type': 'image/png' }),
          body: { getReader: () => reader },
        }),
      );

      await expect(fetchImageAsDataUri('https://cdn.test/rejecting-cancel.png')).resolves.toBeNull();
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(rejectionCatch).toHaveBeenCalledTimes(1);
      expect(loggerWarn).toHaveBeenCalledTimes(1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('returns null and cancels once when reading the body fails', async () => {
    let pullCount = 0;
    const stream = new ReadableStream({
      pull(controller) {
        pullCount += 1;
        if (pullCount === 1) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          return;
        }
        throw new Error('read failed');
      },
    });
    const reader = stream.getReader();
    const cancel = vi.spyOn(reader, 'cancel');
    const loggerWarn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      asOpaque<Response>({
        ok: true,
        headers: new Headers({ 'Content-Type': 'image/png' }),
        body: { getReader: () => reader },
      }),
    );

    await expect(fetchImageAsDataUri('https://cdn.test/read-error.png')).resolves.toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(loggerWarn).toHaveBeenCalledTimes(1);
    expect(loggerWarn).not.toHaveBeenCalledWith('[ogData] Rejected oversized image body for OG', expect.anything());
  });

  it('rejects an oversized declared body without touching the response body', async () => {
    let bodyAccessed = false;
    let getReaderCalled = false;
    const loggerWarn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const response = asOpaque<Response>({
      ok: true,
      headers: new Headers({
        'Content-Type': 'image/png',
        'Content-Length': String(OG_IMAGE_MAX_BYTES + 1),
      }),
      get body() {
        bodyAccessed = true;
        return {
          getReader: () => {
            getReaderCalled = true;
            throw new Error('body must not be read');
          },
        };
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    await expect(fetchImageAsDataUri('https://cdn.test/header-only.png')).resolves.toBeNull();
    expect(bodyAccessed).toBe(false);
    expect(getReaderCalled).toBe(false);
    expect(loggerWarn).toHaveBeenCalledTimes(1);
    expect(loggerWarn).toHaveBeenCalledWith(
      '[ogData] Rejected oversized image body for OG',
      expect.objectContaining({ maxBytes: OG_IMAGE_MAX_BYTES }),
    );
  });

  it('accepts a body whose declared length is exactly at the cap', async () => {
    const png = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 200, g: 0, b: 0 } },
    })
      .png()
      .toBuffer();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(new Uint8Array(png), {
        status: 200,
        headers: { 'Content-Type': 'image/png', 'Content-Length': String(OG_IMAGE_MAX_BYTES) },
      }),
    );

    await expect(fetchImageAsDataUri('https://cdn.test/exact.png')).resolves.toMatch(/^data:image\/png;base64,/);
  });

  it('transcodes a fetched image to a base64 PNG data URI', async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 200, g: 0, b: 0 } } })
      .png()
      .toBuffer();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(new Uint8Array(png), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );

    const result = await fetchImageAsDataUri('https://cdn.test/a.png');

    expect(result).toMatch(/^data:image\/png;base64,/);
  });

  it('passes explicit limitInputPixels and libvips timeout options to sharp', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );

    await expect(fetchImageAsDataUri('https://cdn.test/options.png')).resolves.toMatch(/^data:image\/png;base64,/);

    expect(vi.mocked(sharp)).toHaveBeenCalledWith(expect.any(Buffer), {
      limitInputPixels: OG_IMAGE_MAX_INPUT_PIXELS,
    });
    expect(timeoutMock).toHaveBeenCalledWith({ seconds: OG_IMAGE_DECODE_TIMEOUT_SECONDS });
  });

  it('keeps mediaInFlight occupied on timeout until a slow Sharp decode settles, preventing duplicate decodes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const deferred = Promise.withResolvers<Buffer>();
    toBufferMock.mockImplementationOnce(() => deferred.promise);

    const url = 'https://cdn.test/slow-sharp-same-uri.png';
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(
        async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
      );

    const first = fetchOgMediaAsDataUri(url);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sharp)).toHaveBeenCalledTimes(1);

    // Media deadline fires while Sharp is still decoding.
    await vi.advanceTimersByTimeAsync(MEDIA_FETCH_TIMEOUT_MS);
    await expect(first).resolves.toBeNull();

    // Repeated callers for the same URI while Sharp is still active must NOT spawn a 2nd fetch or 2nd Sharp decode.
    await expect(fetchOgMediaAsDataUri(url)).resolves.toBeNull();
    await expect(fetchOgMediaAsDataUri(url)).resolves.toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sharp)).toHaveBeenCalledTimes(1);

    // Once Sharp finally settles, mediaInFlight cleans up (without caching the timed-out result) and a later request succeeds.
    deferred.resolve(Buffer.from('late-png'));
    await vi.advanceTimersByTimeAsync(0);

    await expect(fetchOgMediaAsDataUri(url)).resolves.toMatch(/^data:image\/png;base64,/);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(vi.mocked(sharp)).toHaveBeenCalledTimes(2);
  });

  it('bounds concurrent Sharp decodes across distinct URIs, fails fast without caching saturation misses, and recovers when slots free', async () => {
    vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const deferreds = Array.from({ length: OG_SHARP_MAX_CONCURRENCY }, () => Promise.withResolvers<Buffer>());
    for (const deferred of deferreds) {
      toBufferMock.mockImplementationOnce(() => deferred.promise);
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );

    const activeLoads = deferreds.map((_d, index) => fetchOgMediaAsDataUri(`https://cdn.test/concurrent-${index}.png`));
    await vi.waitFor(() => expect(vi.mocked(sharp)).toHaveBeenCalledTimes(OG_SHARP_MAX_CONCURRENCY));

    // A distinct URI beyond the concurrency cap fails fast to null without spawning a 5th Sharp decode or caching null.
    const overflowUrl = 'https://cdn.test/overflow-uri.png';
    await expect(fetchOgMediaAsDataUri(overflowUrl)).resolves.toBeNull();
    expect(vi.mocked(sharp)).toHaveBeenCalledTimes(OG_SHARP_MAX_CONCURRENCY);

    // Free the active slots and verify the previously rejected URI now decodes and succeeds.
    for (const deferred of deferreds) deferred.resolve(Buffer.from('ok-png'));
    await expect(Promise.all(activeLoads)).resolves.toEqual(
      Array.from({ length: OG_SHARP_MAX_CONCURRENCY }, () => expect.stringMatching(/^data:image\/png;base64,/)),
    );

    await expect(fetchOgMediaAsDataUri(overflowUrl)).resolves.toMatch(/^data:image\/png;base64,/);
    expect(vi.mocked(sharp)).toHaveBeenCalledTimes(OG_SHARP_MAX_CONCURRENCY + 1);
  });

  it('classifies Sharp timeout vs corrupt decode and propagates saturation/timeout to Cache-Control: no-store in renderListingOg and renderShopOg', async () => {
    vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    const seller = '8mmmaouyode95qf7scbt4moytceiga4we5i3fwra71xapmwguwdy';

    // Direct classification checks in ogData.ts: libvips timeout -> degraded(timeout); corrupt image -> missing; 404 -> missing.
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );
    toBufferMock.mockRejectedValueOnce(new Error('pngload_buffer: timeout: 42% complete'));
    await expect(fetchImageAsDataUriResult('https://cdn.test/libvips-timeout.png')).resolves.toEqual({
      kind: 'degraded',
      reason: 'timeout',
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );
    toBufferMock.mockRejectedValueOnce(new Error('Input buffer contains unsupported image format'));
    await expect(fetchImageAsDataUriResult('https://cdn.test/corrupt.png')).resolves.toEqual({ kind: 'missing' });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('Not Found', { status: 404 }));
    await expect(fetchOgMediaResult('https://cdn.test/missing-404.png')).resolves.toEqual({ kind: 'missing' });

    // End-to-end: saturate all 4 Sharp slots, then render a listing OG card and a shop OG card -> both emit Cache-Control: no-store.
    vi.mocked(sharp).mockClear();
    const deferreds = Array.from({ length: OG_SHARP_MAX_CONCURRENCY }, () => Promise.withResolvers<Buffer>());
    for (const deferred of deferreds) {
      toBufferMock.mockImplementationOnce(() => deferred.promise);
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );

    const saturatingLoads = deferreds.map((_d, index) => fetchOgMediaResult(`https://cdn.test/saturate-${index}.png`));
    await vi.waitFor(() => expect(vi.mocked(sharp)).toHaveBeenCalledTimes(OG_SHARP_MAX_CONCURRENCY));

    const listing = createCommerceListingFixture({
      ownerPubky: seller,
      listingId: 'aa540efdabb144c0babc304c5d19f1d3',
    });
    listing.media = [{ ...listing.media[0], url: `pubky://${seller}/pub/pubky.app/marketplace/v1/media/cover` }];
    const shop = createCommerceShopFixture({
      ownerPubky: seller,
      avatarUrl: `pubky://${seller}/pub/pubky.app/marketplace/v1/media/avatar`,
      bannerUrl: undefined,
    });

    pubkyClientFetchMock.mockImplementation(async (url: string) => {
      if (url.includes(`/listings/${listing.listingId}`)) {
        return new Response(JSON.stringify(listing), { status: 200 });
      }
      if (url.includes('/shop')) {
        return new Response(JSON.stringify(shop), { status: 200 });
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } });
    });

    const saturatedListingRes = await renderListingOg({ sellerPubky: seller, listingId: listing.listingId });
    expect(saturatedListingRes.headers.get('cache-control')).toBe(OG_NO_STORE_CACHE_HEADERS['cache-control']);

    const saturatedShopRes = await renderShopOg({ sellerPubky: seller });
    expect(saturatedShopRes.headers.get('cache-control')).toBe(OG_NO_STORE_CACHE_HEADERS['cache-control']);

    // Release slots: subsequent renders decode cleanly and emit public cache headers.
    for (const deferred of deferreds) deferred.resolve(Buffer.from('ok-png'));
    await Promise.all(saturatingLoads);

    const healthyListingRes = await renderListingOg({ sellerPubky: seller, listingId: listing.listingId });
    expect(healthyListingRes.headers.get('cache-control')).toBe(OG_COMMERCE_CACHE_HEADERS['cache-control']);

    const healthyShopRes = await renderShopOg({ sellerPubky: seller });
    expect(healthyShopRes.headers.get('cache-control')).toBe(OG_COMMERCE_CACHE_HEADERS['cache-control']);

    // End-to-end media timeout also emits Cache-Control: no-store for both listing and shop OG cards.
    resetOgCommerceCacheForTests();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const hungSharpListing = Promise.withResolvers<Buffer>();
    const hungSharpShop = Promise.withResolvers<Buffer>();
    toBufferMock
      .mockImplementationOnce(() => hungSharpListing.promise)
      .mockImplementationOnce(() => hungSharpShop.promise);

    const timedOutListingPromise = renderListingOg({ sellerPubky: seller, listingId: listing.listingId });
    const timedOutShopPromise = renderShopOg({ sellerPubky: seller });
    await vi.advanceTimersByTimeAsync(MEDIA_FETCH_TIMEOUT_MS);

    const timedOutListingRes = await timedOutListingPromise;
    const timedOutShopRes = await timedOutShopPromise;
    expect(timedOutListingRes.headers.get('cache-control')).toBe(OG_NO_STORE_CACHE_HEADERS['cache-control']);
    expect(timedOutShopRes.headers.get('cache-control')).toBe(OG_NO_STORE_CACHE_HEADERS['cache-control']);

    hungSharpListing.resolve(Buffer.from('late'));
    hungSharpShop.resolve(Buffer.from('late'));
    await vi.advanceTimersByTimeAsync(0);
  });
});
