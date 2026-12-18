'use client';

import type { TImportImageMedia } from '@/application/import-image/import-image-upload';
import {
  IMPORT_IMAGE_BATCH_MAX_WAIT_SECONDS,
  IMPORT_IMAGE_MAX_BYTES,
  IMPORT_IMAGE_MAX_COUNT,
  IMPORT_IMAGE_MAX_TOTAL_BYTES,
  IMPORT_IMAGE_MAX_TOTAL_WAIT_SECONDS,
} from '@/config/import-image';
import { CommerceController } from '@/controllers/commerce/commerce';
import { ImportImageUploadController } from '@/controllers/import-image/import-image-upload';
import { mapWithConcurrency } from '@/libs/commerce/concurrency';
import type { TImportImageResultRow } from '@/pipes/import-image/import-image.types';
import { ImportImageValidators } from '@/pipes/import-image/import-image.validators';

const IMPORT_IMAGE_UPLOAD_CONCURRENCY = 4;

export type TImportImageResult = TImportImageResultRow & {
  /** Present when `status` is `uploaded`: the record to put on the listing. */
  media?: TImportImageMedia;
};

export type TImportImageProgress = { done: number; total: number; url: string | null };

export type TImportImageRunParams = {
  ownerPubky: string;
  /** One entry per image reference in the import file, in file order. Duplicates share one upload. */
  urls: string[];
  altText?: (url: string, index: number) => string;
  signal?: AbortSignal;
  /** Maximum concurrent image uploads (defaults to `IMPORT_IMAGE_UPLOAD_CONCURRENCY`). */
  concurrency?: number;
  onProgress?: (progress: TImportImageProgress) => void;
  /** Called every second with the seconds left while the route asks the client to wait, and with `null` when the wait is over. */
  onWait?: (secondsLeft: number | null) => void;
  /** Called with each distinct photo's outcome as soon as it is known, before the run ends. */
  onResult?: (result: TImportImageResult) => void;
  /**
   * Called with a photo's media record after it is prepared and before its file is written, and awaited. A caller
   * that records it there can find the file again if the page is lost before the upload is recorded as done.
   * An error here stops the run before the file is written.
   */
  onPrepared?: (url: string, media: TImportImageMedia) => Promise<void>;
};

export type TImportImageRunResult = {
  /** One result per input entry, in input order. */
  results: TImportImageResult[];
  fetchedBytes: number;
};

const DEFAULT_ALT_TEXT = 'Imported product photo';

/**
 * Fetches each image URL through the server route and writes the bytes to the
 * signed-in seller's homeserver through `CommerceController.commitCreateMedia`,
 * running up to `concurrency` photos in flight at once. One image failing
 * never stops the run: it becomes a `failed` result with a reason. Enforces
 * the per-run count and byte budgets. When the route answers `rate_limited`
 * with a `Retry-After`, concurrent workers share one cooldown wait (reporting
 * it through `onWait`) and retry; a wait over `IMPORT_IMAGE_BATCH_MAX_WAIT_SECONDS`,
 * or more waiting in all than `IMPORT_IMAGE_MAX_TOTAL_WAIT_SECONDS`, gives the
 * image up as `rate_limited`.
 */
export async function uploadImportImages({
  ownerPubky,
  urls,
  altText,
  signal,
  concurrency = IMPORT_IMAGE_UPLOAD_CONCURRENCY,
  onProgress,
  onWait,
  onResult,
  onPrepared,
}: TImportImageRunParams): Promise<TImportImageRunResult> {
  const trimmed = urls.map((url) => url.trim());
  const unique = [...new Set(trimmed)];
  const outcomes = new Map<string, TImportImageResult>();
  let fetchedBytes = 0;
  let reservedBytes = 0;
  const budgetWaiters: Array<() => void> = [];
  let done = 0;
  let waitedMs = 0;
  let cooldownUntilMs = 0;
  let pauseGeneration = 0;
  let activePause: { generation: number; promise: Promise<boolean> } | null = null;
  const fatalAbort = new AbortController();
  let fatalError: unknown = null;
  let hasFatalError = false;

  const notifyBudgetWaiters = () => {
    while (budgetWaiters.length > 0) {
      budgetWaiters.shift()?.();
    }
  };

  const waitForBudgetRelease = (): Promise<void> => {
    if (hasFatalError || signal?.aborted || fatalAbort.signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const doneWaiting = () => {
        signal?.removeEventListener('abort', doneWaiting);
        fatalAbort.signal.removeEventListener('abort', doneWaiting);
        const idx = budgetWaiters.indexOf(doneWaiting);
        if (idx >= 0) budgetWaiters.splice(idx, 1);
        resolve();
      };
      budgetWaiters.push(doneWaiting);
      signal?.addEventListener('abort', doneWaiting, { once: true });
      fatalAbort.signal.addEventListener('abort', doneWaiting, { once: true });
    });
  };

  const report = (url: string | null) => onProgress?.({ done, total: unique.length, url });
  report(null);

  await mapWithConcurrency(unique, concurrency, async (url, index) => {
    if (hasFatalError) return;
    const outcome = await uploadOne(url, index);
    if (hasFatalError) return;
    outcomes.set(url, outcome);
    onResult?.(outcome);
    done += 1;
    report(url);
  });

  if (hasFatalError) throw fatalError;

  return { results: trimmed.map((url) => outcomes.get(url) as TImportImageResult), fetchedBytes };

  async function waitForCooldown(wait: number): Promise<'ok' | 'cancelled' | 'exceeded'> {
    if (!Number.isFinite(wait) || wait <= 0 || wait > IMPORT_IMAGE_BATCH_MAX_WAIT_SECONDS) {
      return 'exceeded';
    }
    const now = Date.now();
    const requestedUntilMs = now + Math.ceil(wait * 1_000);
    const currentUntilMs = Math.max(now, cooldownUntilMs);
    const additionalMs = Math.max(0, requestedUntilMs - currentUntilMs);
    if (waitedMs + additionalMs > IMPORT_IMAGE_MAX_TOTAL_WAIT_SECONDS * 1_000) {
      return 'exceeded';
    }
    waitedMs += additionalMs;
    cooldownUntilMs = Math.max(cooldownUntilMs, requestedUntilMs);
    if (!activePause) {
      const generation = (pauseGeneration += 1);
      const promise = countdownUntilDeadline(generation);
      activePause = { generation, promise };
    }
    return (await activePause.promise) ? 'ok' : 'cancelled';
  }

  async function uploadOne(url: string, index: number): Promise<TImportImageResult> {
    if (signal?.aborted || hasFatalError) return failed(url, 'cancelled');
    if (!ImportImageValidators.validateUrl(url).ok) return failed(url, 'invalid_url');
    if (index >= IMPORT_IMAGE_MAX_COUNT) return failed(url, 'limit_reached');

    let prepared: Awaited<ReturnType<typeof ImportImageUploadController.fetchAndPrepare>>;
    for (;;) {
      let reservation: number | null = null;
      while (reservation === null) {
        if (hasFatalError || signal?.aborted) return failed(url, 'cancelled');
        if (activePause) {
          if (!(await activePause.promise)) return failed(url, 'cancelled');
          continue;
        }
        const available = IMPORT_IMAGE_MAX_TOTAL_BYTES - fetchedBytes - reservedBytes;
        if (available > 0) {
          reservation = Math.min(available, IMPORT_IMAGE_MAX_BYTES);
          reservedBytes += reservation;
          break;
        }
        if (reservedBytes === 0) return failed(url, 'budget_exceeded');
        await waitForBudgetRelease();
      }

      let actualBytes = 0;
      try {
        prepared = await ImportImageUploadController.fetchAndPrepare({
          ownerPubky,
          url,
          altText: altText?.(url, index) ?? DEFAULT_ALT_TEXT,
          remainingBytes: reservation,
          signal,
        });
        actualBytes = prepared.fetchedBytes;
      } finally {
        reservedBytes -= reservation;
        fetchedBytes += actualBytes;
        notifyBudgetWaiters();
      }
      if (prepared.ok || prepared.reason !== 'rate_limited' || prepared.retryAfterSeconds === undefined) break;

      const cooldown = await waitForCooldown(prepared.retryAfterSeconds);
      if (cooldown === 'exceeded') return failed(url, 'rate_limited');
      if (cooldown === 'cancelled') return failed(url, 'cancelled');
    }
    if (!prepared.ok) return failed(url, prepared.reason);
    if (hasFatalError) return failed(url, 'cancelled');

    try {
      await onPrepared?.(url, prepared.media);
    } catch (error) {
      if (!hasFatalError) {
        hasFatalError = true;
        fatalError = error;
        fatalAbort.abort();
        notifyBudgetWaiters();
      }
      throw error;
    }
    if (hasFatalError) return failed(url, 'cancelled');

    try {
      await CommerceController.commitCreateMedia(prepared.media.id, prepared.bytes, { expectedOwner: ownerPubky });
    } catch {
      return failed(url, 'upload_failed');
    }
    return { url, status: 'uploaded', media: prepared.media };
  }

  async function countdownUntilDeadline(generation: number): Promise<boolean> {
    let lastReportedSeconds: number | null = null;
    try {
      for (;;) {
        if (hasFatalError || signal?.aborted) {
          cooldownUntilMs = 0;
          return false;
        }
        const remainingMs = cooldownUntilMs - Date.now();
        if (remainingMs <= 0) return true;
        const remainingSeconds = Math.ceil(remainingMs / 1_000);
        if (remainingSeconds !== lastReportedSeconds) {
          lastReportedSeconds = remainingSeconds;
          onWait?.(remainingSeconds);
        }
        const nextTickMs = remainingMs % 1_000 || 1_000;
        if (!(await sleep(nextTickMs, signal, fatalAbort.signal))) {
          cooldownUntilMs = 0;
          return false;
        }
      }
    } finally {
      if (activePause?.generation === generation) {
        activePause = null;
      }
      onWait?.(null);
    }
  }
}

function sleep(ms: number, signal?: AbortSignal, internalSignal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted || internalSignal?.aborted) {
      resolve(false);
      return;
    }
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      internalSignal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      resolve(false);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    internalSignal?.addEventListener('abort', onAbort, { once: true });
  });
}

function failed(url: string, reason: NonNullable<TImportImageResultRow['reason']>): TImportImageResult {
  return { url, status: 'failed', reason };
}
