import { describe, expect, it } from 'vitest';
import { mapWithConcurrency, mapWithConcurrencySettled } from './concurrency';

describe('mapWithConcurrency', () => {
  it('bounds active workers to concurrency and preserves input order', async () => {
    let active = 0;
    let maxActive = 0;
    const items = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

    const results = await mapWithConcurrency(items, 3, async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, (items.length - item) * 2));
      active -= 1;
      return item * 10;
    });

    expect(maxActive).toBe(3);
    expect(results).toEqual(items.map((item) => item * 10));
  });

  it('stops starting queued work when a worker rejects and waits for already-started siblings to settle', async () => {
    const started: number[] = [];
    let siblingSettled = false;
    await expect(
      mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (item) => {
        started.push(item);
        if (item === 1) throw new Error('boom');
        await new Promise((resolve) => setTimeout(resolve, 15));
        if (item === 0) siblingSettled = true;
        return item;
      }),
    ).rejects.toThrow('boom');

    expect(siblingSettled).toBe(true);
    expect(started.length).toBeLessThan(6);
  });

  it.each([0, -3, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'normalizes non-positive or non-finite concurrency (%s) instead of skipping work',
    async (badConcurrency) => {
      const results = await mapWithConcurrency([1, 2, 3], badConcurrency, async (item) => item * 3);
      expect(results).toEqual([3, 6, 9]);
    },
  );

  it('isolates per-item rejections in mapWithConcurrencySettled', async () => {
    const settled = await mapWithConcurrencySettled([1, 2, 3, 4], 2, async (item) => {
      if (item === 2) throw new Error('bad item');
      return item * 2;
    });

    expect(settled).toEqual([
      { status: 'fulfilled', value: 2 },
      { status: 'rejected', reason: expect.any(Error) },
      { status: 'fulfilled', value: 6 },
      { status: 'fulfilled', value: 8 },
    ]);
  });
});
