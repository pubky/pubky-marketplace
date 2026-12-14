import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TImportImagePrepareResult } from '@/application/import-image/import-image-upload';
import {
  IMPORT_IMAGE_BATCH_MAX_WAIT_SECONDS,
  IMPORT_IMAGE_MAX_COUNT,
  IMPORT_IMAGE_MAX_TOTAL_BYTES,
  IMPORT_IMAGE_MAX_TOTAL_WAIT_SECONDS,
} from '@/config/import-image';
import { CommerceController } from '@/controllers/commerce/commerce';
import { ImportImageUploadController } from '@/controllers/import-image/import-image-upload';
import { uploadImportImages } from './useImportImageUpload';

const OWNER = 'o'.repeat(52);

const prepared = (id: string, fetchedBytes = 100): TImportImagePrepareResult => ({
  ok: true,
  fetchedBytes,
  bytes: new Uint8Array([1, 2, 3]),
  media: {
    id,
    type: 'image',
    url: `pubky://${OWNER}/pub/pubky.app/marketplace/v1/media/${id}`,
    contentHash: 'a'.repeat(64),
    mimeType: 'image/png',
    byteSize: 3,
    width: 10,
    height: 10,
    altText: 'Imported product photo',
  },
});

describe('uploadImportImages', () => {
  const prepareSpy = vi.spyOn(ImportImageUploadController, 'fetchAndPrepare');
  const writeSpy = vi.spyOn(CommerceController, 'commitCreateMedia');

  beforeEach(() => {
    vi.clearAllMocks();
    let counter = 0;
    prepareSpy.mockImplementation(async () => prepared(`m${(counter += 1)}`));
    writeSpy.mockResolvedValue('pubky://ok');
  });

  it('uploads each image through the seller media write and returns a record per entry', async () => {
    const { results } = await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'],
    });

    expect(results.map((result) => [result.url, result.status])).toEqual([
      ['https://a.example.com/1.png', 'uploaded'],
      ['https://a.example.com/2.png', 'uploaded'],
    ]);
    expect(writeSpy).toHaveBeenCalledTimes(2);
    expect(writeSpy).toHaveBeenCalledWith('m1', new Uint8Array([1, 2, 3]), { expectedOwner: OWNER });
    expect(results[0].media?.id).toBe('m1');
  });

  it('reports a per-image failure with its reason and keeps going', async () => {
    prepareSpy
      .mockResolvedValueOnce({ ok: false, reason: 'blocked_address', fetchedBytes: 0 })
      .mockResolvedValueOnce(prepared('m2'))
      .mockResolvedValueOnce({ ok: false, reason: 'not_image', fetchedBytes: 50 });

    const { results } = await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png', 'https://a.example.com/3.png'],
    });

    expect(results.map(({ url, status, reason }) => ({ url, status, reason }))).toEqual([
      { url: 'https://a.example.com/1.png', status: 'failed', reason: 'blocked_address' },
      { url: 'https://a.example.com/2.png', status: 'uploaded', reason: undefined },
      { url: 'https://a.example.com/3.png', status: 'failed', reason: 'not_image' },
    ]);
  });

  it('reports upload_failed when the homeserver write throws, without losing later images', async () => {
    writeSpy.mockRejectedValueOnce(new Error('403 session lacks write access'));
    const { results } = await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'],
    });
    expect(results[0]).toMatchObject({ status: 'failed', reason: 'upload_failed' });
    expect(results[1].status).toBe('uploaded');
  });

  it('rejects malformed and non-https URLs locally without calling the route', async () => {
    const { results } = await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['', 'http://a.example.com/1.png', 'not a url', 'https://10.0.0.1:8443/x.png'],
    });
    expect(results.every((result) => result.status === 'failed' && result.reason === 'invalid_url')).toBe(true);
    expect(prepareSpy).not.toHaveBeenCalled();
  });

  it('uploads a repeated URL once and shares the result', async () => {
    const { results } = await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', ' https://a.example.com/1.png '],
    });
    expect(prepareSpy).toHaveBeenCalledTimes(1);
    expect(results[0].media?.id).toBe(results[1].media?.id);
  });

  it('stops fetching once the per-import byte budget is spent and passes the remaining budget down', async () => {
    prepareSpy
      .mockResolvedValueOnce(prepared('m1', IMPORT_IMAGE_MAX_TOTAL_BYTES - 10))
      .mockResolvedValueOnce({ ok: false, reason: 'budget_exceeded', fetchedBytes: 20 });

    const { results, fetchedBytes } = await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png', 'https://a.example.com/3.png'],
      concurrency: 1,
    });

    expect(prepareSpy.mock.calls[1][0].remainingBytes).toBe(10);
    expect(results[1]).toMatchObject({ status: 'failed', reason: 'budget_exceeded' });
    expect(results[2]).toMatchObject({ status: 'failed', reason: 'budget_exceeded' });
    expect(prepareSpy).toHaveBeenCalledTimes(2);
    expect(fetchedBytes).toBe(IMPORT_IMAGE_MAX_TOTAL_BYTES + 10);
  });

  it('atomically reserves byte budget at default concurrency 4 so concurrent fetches never overshoot IMPORT_IMAGE_MAX_TOTAL_BYTES', async () => {
    // 10 images each sized at 10 MiB = exact 100 MiB total cap, plus 4 more images that must not overshoot.
    const TEN_MIB = 10 * 1024 * 1024;
    let totalBytesRequested = 0;
    prepareSpy.mockImplementation(async ({ url, remainingBytes }) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      const size = Math.min(remainingBytes, TEN_MIB);
      totalBytesRequested += size;
      return prepared(`id-${url.split('/').pop()}`, size);
    });
    const urls = Array.from({ length: 14 }, (_, i) => `https://a.example.com/big-${i}.png`);

    const { results, fetchedBytes } = await uploadImportImages({ ownerPubky: OWNER, urls });

    expect(fetchedBytes).toBe(IMPORT_IMAGE_MAX_TOTAL_BYTES);
    expect(totalBytesRequested).toBe(IMPORT_IMAGE_MAX_TOTAL_BYTES);
    expect(results.filter((entry) => entry.status === 'uploaded')).toHaveLength(10);
    expect(results.filter((entry) => entry.reason === 'budget_exceeded')).toHaveLength(4);
    expect(prepareSpy).toHaveBeenCalledTimes(10);
  });

  it('uploads images with bounded concurrency up to 4 in flight and preserves input order', async () => {
    let active = 0;
    let maxActive = 0;
    prepareSpy.mockImplementation(async ({ url }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return prepared(`id-${url.split('/').pop()}`);
    });
    const urls = Array.from({ length: 10 }, (_, i) => `https://a.example.com/${i}.png`);

    const { results } = await uploadImportImages({ ownerPubky: OWNER, urls });

    expect(maxActive).toBe(4);
    expect(results.map((result) => result.url)).toEqual(urls);
    expect(results.every((result) => result.status === 'uploaded')).toBe(true);
  });

  it('caps the number of distinct images per import', async () => {
    const urls = Array.from({ length: IMPORT_IMAGE_MAX_COUNT + 2 }, (_, i) => `https://a.example.com/${i}.png`);
    const { results } = await uploadImportImages({ ownerPubky: OWNER, urls });
    expect(prepareSpy).toHaveBeenCalledTimes(IMPORT_IMAGE_MAX_COUNT);
    expect(results.slice(-2).map((result) => result.reason)).toEqual(['limit_reached', 'limit_reached']);
  });

  it('marks the rest cancelled when aborted mid-run', async () => {
    const controller = new AbortController();
    prepareSpy.mockImplementationOnce(async () => {
      controller.abort();
      return prepared('m1');
    });
    const { results } = await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'],
      signal: controller.signal,
    });
    expect(results[0].status).toBe('uploaded');
    expect(results[1]).toMatchObject({ status: 'failed', reason: 'cancelled' });
  });

  it('reports progress after every distinct image', async () => {
    const onProgress = vi.fn();
    await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'],
      onProgress,
    });
    expect(onProgress.mock.calls.map(([progress]) => [progress.done, progress.total])).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
  });
});

describe('uploadImportImages recording an upload before it is written', () => {
  const prepareSpy = vi.spyOn(ImportImageUploadController, 'fetchAndPrepare');
  const writeSpy = vi.spyOn(CommerceController, 'commitCreateMedia');

  beforeEach(() => {
    vi.clearAllMocks();
    let counter = 0;
    prepareSpy.mockImplementation(async () => prepared(`m${(counter += 1)}`));
    writeSpy.mockResolvedValue('pubky://ok');
  });

  it("hands over each photo's media record, and waits for it, before the file is written", async () => {
    const order: string[] = [];
    writeSpy.mockImplementation(async (id) => {
      order.push(`write ${String(id)}`);
      return 'pubky://ok';
    });
    await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'],
      onPrepared: async (url, media) => {
        order.push(`record ${media.id}`);
        await Promise.resolve();
        order.push(`recorded ${url.split('/').pop()}`);
      },
    });
    expect(order.indexOf('record m1')).toBeLessThan(order.indexOf('recorded 1.png'));
    expect(order.indexOf('recorded 1.png')).toBeLessThan(order.indexOf('write m1'));
    expect(order.indexOf('record m2')).toBeLessThan(order.indexOf('recorded 2.png'));
    expect(order.indexOf('recorded 2.png')).toBeLessThan(order.indexOf('write m2'));
  });

  it('writes nothing, and stops the run, when the record cannot be kept', async () => {
    await expect(
      uploadImportImages({
        ownerPubky: OWNER,
        urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'],
        onPrepared: async () => {
          throw new Error('storage unavailable');
        },
      }),
    ).rejects.toThrow('storage unavailable');
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('is asked once per distinct photo and never for one that could not be prepared', async () => {
    prepareSpy.mockResolvedValueOnce({ ok: false, reason: 'not_image', fetchedBytes: 0 });
    const onPrepared = vi.fn(async () => undefined);
    await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png', 'https://a.example.com/2.png'],
      onPrepared,
    });
    expect(onPrepared).toHaveBeenCalledTimes(1);
    expect(onPrepared).toHaveBeenCalledWith('https://a.example.com/2.png', expect.objectContaining({ id: 'm1' }));
  });
});

describe('uploadImportImages when the route asks to slow down', () => {
  const prepareSpy = vi.spyOn(ImportImageUploadController, 'fetchAndPrepare');
  const writeSpy = vi.spyOn(CommerceController, 'commitCreateMedia');
  const limited = (retryAfterSeconds?: number): TImportImagePrepareResult => ({
    ok: false,
    reason: 'rate_limited',
    fetchedBytes: 0,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    let counter = 0;
    prepareSpy.mockImplementation(async () => prepared(`m${(counter += 1)}`));
    writeSpy.mockResolvedValue('pubky://ok');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits the Retry-After, counting the seconds down, then loads the same photo and carries on', async () => {
    prepareSpy.mockResolvedValueOnce(prepared('m1')).mockResolvedValueOnce(limited(3));
    const onWait = vi.fn();
    const pending = uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png', 'https://a.example.com/3.png'],
      onWait,
    });
    await vi.advanceTimersByTimeAsync(3_000);
    const { results } = await pending;
    expect(onWait.mock.calls.map(([seconds]) => seconds)).toEqual([3, 2, 1, null]);
    expect(results.map((result) => result.status)).toEqual(['uploaded', 'uploaded', 'uploaded']);
    expect(prepareSpy).toHaveBeenCalledTimes(4);
    expect(prepareSpy.mock.calls.filter(([params]) => params.url === 'https://a.example.com/2.png')).toHaveLength(2);
  });

  it('does not wait for a Retry-After over the bound, and gives that photo up as rate limited', async () => {
    prepareSpy.mockResolvedValueOnce(limited(IMPORT_IMAGE_BATCH_MAX_WAIT_SECONDS + 1));
    const onWait = vi.fn();
    const { results } = await uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'],
      onWait,
    });
    expect(results[0]).toMatchObject({ status: 'failed', reason: 'rate_limited' });
    expect(results[1]?.status).toBe('uploaded');
    expect(onWait).not.toHaveBeenCalled();
  });

  it('gives a photo up as rate limited when the route gives no wait to follow', async () => {
    prepareSpy.mockResolvedValueOnce(limited());
    const { results } = await uploadImportImages({ ownerPubky: OWNER, urls: ['https://a.example.com/1.png'] });
    expect(results[0]).toMatchObject({ status: 'failed', reason: 'rate_limited' });
    expect(prepareSpy).toHaveBeenCalledTimes(1);
  });

  it('stops waiting once the run has waited its fill, leaving the rest as rate limited', async () => {
    prepareSpy.mockImplementation(async () => limited(IMPORT_IMAGE_BATCH_MAX_WAIT_SECONDS));
    const onWait = vi.fn();
    const pending = uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'],
      onWait,
    });
    await vi.advanceTimersByTimeAsync(IMPORT_IMAGE_MAX_TOTAL_WAIT_SECONDS * 1_000);
    const { results } = await pending;
    expect(results.map((result) => result.reason)).toEqual(['rate_limited', 'rate_limited']);
    const waitedSeconds = onWait.mock.calls.filter(([seconds]) => seconds !== null).length;
    expect(waitedSeconds).toBeLessThanOrEqual(IMPORT_IMAGE_MAX_TOTAL_WAIT_SECONDS);
  });

  it('stops waiting when cancelled, and clears the wait', async () => {
    prepareSpy.mockResolvedValueOnce(limited(30));
    const controller = new AbortController();
    const onWait = vi.fn();
    const pending = uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png'],
      signal: controller.signal,
      onWait,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    controller.abort();
    const { results } = await pending;
    expect(results[0]).toMatchObject({ status: 'failed', reason: 'cancelled' });
    expect(onWait.mock.calls.at(-1)).toEqual([null]);
    expect(prepareSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects an over-bound Retry-After immediately even while another worker holds an active pause, and extends valid longer waits monotonically', async () => {
    let secondAttempts = 0;
    let firstAttempts = 0;
    let thirdAttempts = 0;
    prepareSpy.mockImplementation(async ({ url }) => {
      if (url.endsWith('/1.png')) {
        firstAttempts += 1;
        return firstAttempts === 1 ? limited(1) : prepared('m1');
      }
      if (url.endsWith('/2.png')) {
        secondAttempts += 1;
        return limited(IMPORT_IMAGE_BATCH_MAX_WAIT_SECONDS + 5);
      }
      thirdAttempts += 1;
      return thirdAttempts === 1 ? limited(4) : prepared('m3');
    });

    const onWait = vi.fn();
    const pending = uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png', 'https://a.example.com/3.png'],
      onWait,
    });

    // After 1 second, the shared cooldown was extended to 4 seconds by worker 3, so neither 1 nor 3 has retried yet.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(firstAttempts).toBe(1);
    expect(thirdAttempts).toBe(1);
    expect(secondAttempts).toBe(1);

    await vi.advanceTimersByTimeAsync(4_000);
    const { results } = await pending;
    expect(results[0]?.status).toBe('uploaded');
    expect(results[1]).toMatchObject({ status: 'failed', reason: 'rate_limited' });
    expect(results[2]?.status).toBe('uploaded');
    expect(secondAttempts).toBe(1);
    expect(onWait.mock.calls.at(-1)).toEqual([null]);
  });

  it('tracks an absolute retry deadline so a late concurrent Retry-After near a pending tick boundary never retries early', async () => {
    let firstAttempts = 0;
    let secondAttempts = 0;
    let resolveSecondFirstTry!: (value: TImportImagePrepareResult) => void;
    prepareSpy.mockImplementation(async ({ url }) => {
      if (url.endsWith('/1.png')) {
        firstAttempts += 1;
        return firstAttempts === 1 ? limited(1) : prepared('m1');
      }
      secondAttempts += 1;
      if (secondAttempts === 1) {
        return await new Promise<TImportImagePrepareResult>((resolve) => {
          resolveSecondFirstTry = resolve;
        });
      }
      return prepared('m2');
    });

    const onWait = vi.fn();
    const pending = uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'],
      onWait,
    });

    // Worker 1 starts a 1-second cooldown at t = 0. Advance to t = 900 ms (100 ms before the pending 1s tick ends).
    await vi.advanceTimersByTimeAsync(900);
    expect(firstAttempts).toBe(1);
    expect(secondAttempts).toBe(1);

    // Worker 2 receives Retry-After: 4 at t = 900 ms -> absolute deadline is t = 4,900 ms.
    resolveSecondFirstTry(limited(4));
    await Promise.resolve();

    // At t = 4,000 ms (where an integer countdown would have retried early) and t = 4,899 ms, neither worker has retried.
    await vi.advanceTimersByTimeAsync(3_100);
    expect(firstAttempts).toBe(1);
    expect(secondAttempts).toBe(1);

    await vi.advanceTimersByTimeAsync(899);
    expect(firstAttempts).toBe(1);
    expect(secondAttempts).toBe(1);

    // At t = 4,900 ms, the absolute deadline passes and both workers retry and succeed.
    await vi.advanceTimersByTimeAsync(1);
    const { results } = await pending;
    expect(results.map((entry) => entry.status)).toEqual(['uploaded', 'uploaded']);
    expect(firstAttempts).toBe(2);
    expect(secondAttempts).toBe(2);
    expect(onWait.mock.calls.at(-1)).toEqual([null]);
  });

  it('holds budget waiters behind an active Retry-After cooldown with zero prepare calls during cooldown', async () => {
    // Burn 90 MiB so only 10 MiB (1 full reservation) remains; worker 1 grabs it and gets 429
    // while workers 2 and 3 queue in waitForBudgetRelease().
    const TEN_MIB = 10 * 1024 * 1024;
    let duringCooldownCalls = 0;
    let inCooldown = false;
    let firstTailAttempts = 0;
    prepareSpy.mockImplementation(async ({ url }) => {
      if (inCooldown) duringCooldownCalls += 1;
      if (url.includes('/pre-')) return prepared(`pre-${url}`, TEN_MIB);
      if (url.endsWith('/tail-0.png')) {
        firstTailAttempts += 1;
        if (firstTailAttempts === 1) {
          inCooldown = true;
          return limited(3);
        }
      }
      return prepared(`ok-${url}`, 1024);
    });

    const urls = [
      ...Array.from({ length: 9 }, (_, i) => `https://a.example.com/pre-${i}.png`),
      'https://a.example.com/tail-0.png',
      'https://a.example.com/tail-1.png',
      'https://a.example.com/tail-2.png',
    ];
    const pending = uploadImportImages({ ownerPubky: OWNER, urls });

    // During the 3-second cooldown window, zero queued waiters may fire fetchAndPrepare.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(duringCooldownCalls).toBe(0);

    inCooldown = false;
    await vi.advanceTimersByTimeAsync(2_000);
    const { results } = await pending;
    expect(duringCooldownCalls).toBe(0);
    expect(results.every((entry) => entry.status === 'uploaded')).toBe(true);
  });

  it('starts a fresh countdown when a new 429 arrives right after the previous cooldown completes', async () => {
    let attempts = 0;
    prepareSpy.mockImplementation(async () => {
      attempts += 1;
      if (attempts === 1) return limited(1);
      if (attempts === 2) return limited(2);
      return prepared('m1');
    });
    const onWait = vi.fn();
    const pending = uploadImportImages({
      ownerPubky: OWNER,
      urls: ['https://a.example.com/1.png'],
      onWait,
    });

    await vi.advanceTimersByTimeAsync(1_000);
    // Second 429 must start a fresh 2s countdown instead of retrying immediately.
    expect(attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(1_000);

    const { results } = await pending;
    expect(results[0]?.status).toBe('uploaded');
    expect(attempts).toBe(3);
    expect(onWait.mock.calls.map(([seconds]) => seconds)).toEqual([1, null, 2, 1, null]);
  });

  it('interrupts a long sibling cooldown immediately when onPrepared throws a fatal error', async () => {
    prepareSpy.mockImplementation(async ({ url }) => {
      if (url.endsWith('/1.png')) return limited(IMPORT_IMAGE_BATCH_MAX_WAIT_SECONDS);
      return prepared('m2');
    });
    const onWait = vi.fn();

    // Must reject immediately without advancing the 660-second cooldown timer.
    await expect(
      uploadImportImages({
        ownerPubky: OWNER,
        urls: ['https://a.example.com/1.png', 'https://a.example.com/2.png'],
        onWait,
        onPrepared: async () => {
          throw new Error('manifest_store_error');
        },
      }),
    ).rejects.toThrow('manifest_store_error');
    expect(onWait.mock.calls.at(-1)).toEqual([null]);
    expect(writeSpy).not.toHaveBeenCalled();
  });
});
