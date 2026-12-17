// exported for unit tests
export const FX_RATE_CACHE_TTL_MS = 5 * 60 * 1000;
export const FX_RATE_FETCH_TIMEOUT_MS = 10_000;
const FX_RATE_CACHE_MAX_ENTRIES = 8;

type FxCacheEntry = { body: unknown; expiresAt: number };

const fxRateCache = new Map<string, FxCacheEntry>();
const fxRateInFlight = new Map<string, Promise<unknown>>();

function readCachedFxRate(upstream: string): { hit: true; body: unknown } | { hit: false } {
  const entry = fxRateCache.get(upstream);
  if (!entry) return { hit: false };
  if (entry.expiresAt <= Date.now()) {
    fxRateCache.delete(upstream);
    return { hit: false };
  }
  return { hit: true, body: entry.body };
}

function writeCachedFxRate(upstream: string, body: unknown): void {
  fxRateCache.set(upstream, { body, expiresAt: Date.now() + FX_RATE_CACHE_TTL_MS });
  while (fxRateCache.size > FX_RATE_CACHE_MAX_ENTRIES) {
    const oldest = fxRateCache.keys().next().value;
    if (!oldest) break;
    fxRateCache.delete(oldest);
  }
}

/**
 * Bounded 5-minute in-process TTL and single-flight cache for upstream FX rate
 * fetches so Docker and single-seller deployments without CDN caching do not
 * hit Blocktank live on every client refresh. Failed fetches are never cached.
 */
export async function getOrFetchCachedFxRate(upstream: string, load: () => Promise<unknown>): Promise<unknown> {
  const cached = readCachedFxRate(upstream);
  if (cached.hit) return cached.body;

  let pending = fxRateInFlight.get(upstream);
  if (!pending) {
    const request = load()
      .then((body) => {
        writeCachedFxRate(upstream, body);
        return body;
      })
      .finally(() => {
        if (fxRateInFlight.get(upstream) === request) {
          fxRateInFlight.delete(upstream);
        }
      });
    fxRateInFlight.set(upstream, request);
    pending = request;
  }
  return await pending;
}

// exported for unit tests
export function resetFxRateCacheForTests(): void {
  fxRateCache.clear();
  fxRateInFlight.clear();
}
