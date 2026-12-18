import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LISTING_FIAT_CURRENCY_CODES } from '@/config/currencies';
import { getExchangeRateApi } from '@/config/network';
import { HttpStatusCode } from '@/libs/http/http.types';
import { asOpaque } from '@/test-utils/type-assertions';
import { FX_RATE_CACHE_TTL_MS, FX_RATE_FETCH_TIMEOUT_MS, resetFxRateCacheForTests } from './fx-rate-cache';
import { GET } from './route';

const mockFetch = vi.fn();

function ticker(code: string, lastPrice: string) {
  return {
    symbol: `BTC${code}`,
    lastPrice,
    base: 'BTC',
    baseName: 'Bitcoin',
    quote: code,
    quoteName: code,
    currencySymbol: '$',
    currencyFlag: '',
    lastUpdatedAt: 1_792_057_204_198,
  };
}

const FEED = { tickers: [...LISTING_FIAT_CURRENCY_CODES, 'SEK'].map((code) => ticker(code, '81248')) };

describe('API Route: /api/fx-rate', () => {
  beforeEach(() => {
    resetFxRateCacheForTests();
    vi.stubGlobal('fetch', asOpaque<typeof fetch>(mockFetch));
  });

  afterEach(() => {
    vi.useRealTimers();
    resetFxRateCacheForTests();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('reads the Blocktank bitcoin rate feed', async () => {
    mockFetch.mockResolvedValue(Response.json(FEED));

    await GET();

    expect(getExchangeRateApi()).toBe('https://api1.blocktank.to/api/fx/rates/btc');
    expect(mockFetch).toHaveBeenCalledWith('https://api1.blocktank.to/api/fx/rates/btc', {
      method: 'GET',
      signal: expect.any(AbortSignal),
    });
  });

  it('re-serves the feed verbatim, with a ticker for every listing currency', async () => {
    mockFetch.mockResolvedValue(Response.json(FEED));

    const response = await GET();
    const body = (await response.json()) as typeof FEED;

    expect(response.status).toBe(HttpStatusCode.OK);
    expect(body).toEqual(FEED);
    for (const code of LISTING_FIAT_CURRENCY_CODES) {
      expect(body.tickers.map((entry) => entry.symbol)).toContain(`BTC${code}`);
    }
  });

  it('lets the CDN cache the indicative rate for five minutes', async () => {
    mockFetch.mockResolvedValue(Response.json(FEED));

    const response = await GET();

    expect(response.headers.get('Cache-Control')).toBe('public, s-maxage=300, stale-while-revalidate=600');
  });

  it('answers with an error status, not a rate, when the feed is down and does not cache the failure', async () => {
    mockFetch
      .mockResolvedValueOnce(new Response('down', { status: 503, statusText: 'Service Unavailable' }))
      .mockResolvedValueOnce(Response.json(FEED));

    const first = await GET();
    expect(first.ok).toBe(false);
    expect(first.headers.get('Cache-Control')).toBeNull();

    const second = await GET();
    expect(second.status).toBe(HttpStatusCode.OK);
    expect(await second.json()).toEqual(FEED);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('serves repeat requests from the 5-minute in-process TTL cache and refreshes after expiry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-27T12:00:00.000Z'));
    mockFetch.mockImplementation(() => Promise.resolve(Response.json(FEED)));

    const first = await GET();
    const second = await GET();
    expect(first.status).toBe(HttpStatusCode.OK);
    expect(second.status).toBe(HttpStatusCode.OK);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(FX_RATE_CACHE_TTL_MS - 1);
    await GET();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2);
    await GET();
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('coalesces concurrent cold requests into a single upstream fetch', async () => {
    let resolveFetch!: (response: Response) => void;
    mockFetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const pending = Promise.all([GET(), GET(), GET()]);
    resolveFetch(Response.json(FEED));
    const responses = await pending;

    expect(mockFetch).toHaveBeenCalledTimes(1);
    for (const response of responses) {
      expect(response.status).toBe(HttpStatusCode.OK);
      expect(await response.json()).toEqual(FEED);
    }
  });

  it('aborts a hung upstream fetch at the deadline, evicts the single-flight entry, and recovers on retry', async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | undefined;
    mockFetch
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return new Promise<Response>(() => {});
      })
      .mockResolvedValueOnce(Response.json(FEED));

    const firstPending = GET();
    await vi.advanceTimersByTimeAsync(FX_RATE_FETCH_TIMEOUT_MS);
    const first = await firstPending;

    expect(first.ok).toBe(false);
    expect(capturedSignal?.aborted).toBe(true);

    const second = await GET();
    expect(second.status).toBe(HttpStatusCode.OK);
    expect(await second.json()).toEqual(FEED);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
