/**
 * Runs `worker` across `items` with at most `concurrency` promises in flight
 * at once, preserving input order in the returned array. Rejects on the first
 * uncaught error and stops starting queued items once an error occurs.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const normalized = Number.isFinite(concurrency) ? Math.floor(concurrency) : 1;
  const limit = Math.max(1, Math.min(normalized, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let aborted = false;
  let hasError = false;
  let firstError: unknown;

  const runWorker = async () => {
    while (!aborted) {
      const index = nextIndex;
      if (index >= items.length) return;
      nextIndex += 1;
      try {
        results[index] = await worker(items[index] as T, index);
      } catch (error) {
        aborted = true;
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
        return;
      }
    }
  };

  await Promise.allSettled(Array.from({ length: limit }, () => runWorker()));
  if (hasError) throw firstError;
  return results;
}

/**
 * Runs `worker` across `items` with at most `concurrency` promises in flight
 * at once, isolating per-item rejections as `PromiseSettledResult<R>` in input
 * order.
 */
export async function mapWithConcurrencySettled<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  return await mapWithConcurrency(items, concurrency, async (item, index): Promise<PromiseSettledResult<R>> => {
    try {
      return { status: 'fulfilled', value: await worker(item, index) };
    } catch (reason) {
      return { status: 'rejected', reason };
    }
  });
}
