import sharp from 'sharp';
import { IMAGE_MAX_UPLOAD_SIZE } from '@/config/images';
import { Logger } from '@/libs/logger/logger';
import { OG_REVALIDATE } from './ogConstants';

const OG_IMAGE_MAX_EDGE = 1200;
export const OG_IMAGE_MAX_BYTES = IMAGE_MAX_UPLOAD_SIZE;
export const OG_IMAGE_MAX_INPUT_PIXELS = 16_000_000;
export const OG_IMAGE_DECODE_TIMEOUT_SECONDS = 4;
export const OG_SHARP_MAX_CONCURRENCY = 4;

let activeSharpDecodes = 0;
let sharpDecodeEpoch = 0;

/** Resets in-flight Sharp decode concurrency tracking (for tests). */
export function resetOgImageDecodeStateForTests(): void {
  activeSharpDecodes = 0;
  sharpDecodeEpoch += 1;
}

export type OgMediaFetchResult =
  | { kind: 'ok'; dataUri: string }
  | { kind: 'missing' }
  | { kind: 'degraded'; reason: 'saturated' | 'timeout' | 'transient' };

type TranscodeResult =
  | { kind: 'ok'; buffer: Buffer }
  | { kind: 'missing' }
  | { kind: 'degraded'; reason: 'saturated' | 'timeout' };

type ImageBodyResult = { buffer: Buffer } | { overCap: true };

function isSharpTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.message.toLowerCase().includes('timeout');
}

function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError';
}

async function fetchWithAbort(
  url: string,
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
  signal?: AbortSignal,
): Promise<Response> {
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  const fetchPromise = fetcher(url, {
    next: { revalidate: OG_REVALIDATE },
    ...(signal ? { signal } : {}),
  });
  if (!signal) return await fetchPromise;
  // Consume late rejections and cancel any late response stream if abort won first.
  void fetchPromise.then(
    (res) => {
      if (signal.aborted) void res.body?.cancel().catch(() => undefined);
    },
    () => undefined,
  );
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([fetchPromise, abortPromise]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

async function transcodeOgImageToPng(input: Buffer, url: string): Promise<TranscodeResult> {
  if (activeSharpDecodes >= OG_SHARP_MAX_CONCURRENCY) {
    Logger.warn('[ogData] Rejected OG image decode because Sharp concurrency cap is saturated', {
      url,
      maxConcurrency: OG_SHARP_MAX_CONCURRENCY,
    });
    return { kind: 'degraded', reason: 'saturated' };
  }
  const epoch = sharpDecodeEpoch;
  activeSharpDecodes += 1;
  try {
    const buffer = await sharp(input, { limitInputPixels: OG_IMAGE_MAX_INPUT_PIXELS })
      .timeout({ seconds: OG_IMAGE_DECODE_TIMEOUT_SECONDS })
      .resize({ width: OG_IMAGE_MAX_EDGE, height: OG_IMAGE_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    return { kind: 'ok', buffer };
  } catch (error) {
    Logger.warn('[ogData] Failed to transcode image for OG', { url, error });
    if (isSharpTimeoutError(error)) {
      return { kind: 'degraded', reason: 'timeout' };
    }
    return { kind: 'missing' };
  } finally {
    if (epoch === sharpDecodeEpoch) {
      activeSharpDecodes = Math.max(0, activeSharpDecodes - 1);
    }
  }
}

async function readImageBody(res: Response, signal?: AbortSignal): Promise<ImageBodyResult | null> {
  const contentLength = res.headers.get('content-length');
  if (contentLength !== null && Number.parseInt(contentLength, 10) > OG_IMAGE_MAX_BYTES) {
    return { overCap: true };
  }

  const reader = res.body?.getReader();
  if (!reader) return null;

  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    if (signal?.aborted) {
      await reader.cancel().catch(() => undefined);
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    while (true) {
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      if (done) return { buffer: Buffer.concat(chunks) };
      totalBytes += value.byteLength;
      if (totalBytes > OG_IMAGE_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { overCap: true };
      }
      chunks.push(value);
    }
  } catch (error) {
    try {
      await reader.cancel();
    } catch {
      // The original read error is the useful failure.
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // Lock may already be released after cancel.
    }
  }
}

/**
 * Fetches a remote image, transcodes it to PNG, and returns a tagged
 * {@link OgMediaFetchResult}: `{ kind: 'ok', dataUri }` on success,
 * `{ kind: 'missing' }` for ordinary non-transient absence (empty URL, other
 * 4xx, non-image content-type, oversized body, corrupt/pixel-limit decode), or
 * `{ kind: 'degraded', reason }` for transient failures (Sharp concurrency
 * saturation, timeout/abort, or upstream 5xx/408/429/network error).
 *
 * Two reasons this is done up-front rather than letting satori fetch `<img src>`
 * directly:
 *   1. satori fetches lazily while the response streams, so a broken URL surfaces
 *      as an un-catchable 500 at stream time. Pre-fetching keeps every remote
 *      fetch inside catchable async code.
 *   2. The Pubky CDN serves WebP, which satori cannot decode ("u2 is not
 *      iterable"). sharp transcodes WebP/JPEG/PNG → PNG (preserving alpha for
 *      avatars) and downscales to bound the payload.
 */
export async function fetchImageAsDataUriResult(
  url: string | null | undefined,
  fetcher: (input: string, init?: RequestInit) => Promise<Response> = fetch,
  options?: { signal?: AbortSignal },
): Promise<OgMediaFetchResult> {
  if (!url) return { kind: 'missing' };
  const signal = options?.signal;
  try {
    const res = await fetchWithAbort(url, fetcher, signal);
    if (!res.ok) {
      if (res.status >= 500 || res.status === 429 || res.status === 408) {
        return { kind: 'degraded', reason: 'transient' };
      }
      return { kind: 'missing' };
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.startsWith('image/')) return { kind: 'missing' };

    const body = await readImageBody(res, signal);
    if (!body) return { kind: 'missing' };
    if ('overCap' in body) {
      Logger.warn('[ogData] Rejected oversized image body for OG', { url, maxBytes: OG_IMAGE_MAX_BYTES });
      return { kind: 'missing' };
    }
    if (signal?.aborted) return { kind: 'degraded', reason: 'timeout' };

    const transcoded = await transcodeOgImageToPng(body.buffer, url);
    if (transcoded.kind !== 'ok') return transcoded;
    return { kind: 'ok', dataUri: `data:image/png;base64,${transcoded.buffer.toString('base64')}` };
  } catch (error) {
    Logger.warn('[ogData] Failed to fetch/transcode image for OG', { url, error });
    if (signal?.aborted || isAbortError(error)) {
      return { kind: 'degraded', reason: 'timeout' };
    }
    return { kind: 'degraded', reason: 'transient' };
  }
}

/**
 * Convenience wrapper around {@link fetchImageAsDataUriResult} that returns
 * the base64 PNG `data:` URI on success or `null` on any missing/degraded
 * outcome.
 */
export async function fetchImageAsDataUri(
  url: string | null | undefined,
  fetcher: (input: string, init?: RequestInit) => Promise<Response> = fetch,
  options?: { signal?: AbortSignal },
): Promise<string | null> {
  const result = await fetchImageAsDataUriResult(url, fetcher, options);
  return result.kind === 'ok' ? result.dataUri : null;
}
