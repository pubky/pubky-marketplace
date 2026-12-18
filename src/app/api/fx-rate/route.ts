import { NextResponse } from 'next/server';
import { getExchangeRateApi } from '@/config/network';
import { handleApiError } from '@/libs/api/route-error-handler';
import { safeFetch } from '@/libs/error/error.http';
import { httpResponseToError } from '@/libs/error/error.http';
import { ErrorService } from '@/libs/error/error.types';
import { HttpMethod } from '@/libs/http/http.types';
import { withIoDeadline } from '@/libs/http/io-deadline';
import { PARSE_JSON_WITH_BODY_EXCERPT, parseResponseOrThrow } from '@/libs/http/response.utils';
import { FX_RATE_FETCH_TIMEOUT_MS, getOrFetchCachedFxRate } from './fx-rate-cache';

/**
 * Same-origin proxy for the Blocktank bitcoin rate feed
 * (`https://api1.blocktank.to/api/fx/rates/btc`, the feed Bitkit shows). It
 * carries a `BTC<CCY>` ticker for every listing currency, so one response backs
 * the converted price hint in any of them. The upstream sends no
 * Access-Control-Allow-Origin header, so browsers on shop.pubky.app cannot
 * fetch it directly — the "≈" estimates silently died behind a CORS error.
 * This route fetches server-side and re-serves the body verbatim; the service
 * layer keeps all shape validation.
 *
 * Cache mirrors the service's five-minute rate cache so the CDN absorbs
 * repeat lookups; an indicative display estimate does not need to be
 * fresher than that.
 */
const CACHE_HEADERS = {
  headers: {
    'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
  },
};

async function fetchUpstreamFxRate(upstream: string): Promise<unknown> {
  return await withIoDeadline(
    async (signal) => {
      const response = await safeFetch(
        upstream,
        { method: HttpMethod.GET, signal },
        ErrorService.Exchangerate,
        'fxRateProxy',
      );
      if (!response.ok) {
        throw httpResponseToError(response, ErrorService.Exchangerate, 'fxRateProxy', upstream);
      }
      return await parseResponseOrThrow<unknown>(
        response,
        ErrorService.Exchangerate,
        'fxRateProxy',
        upstream,
        PARSE_JSON_WITH_BODY_EXCERPT,
      );
    },
    {
      service: ErrorService.Exchangerate,
      operation: 'fxRateProxy',
      timeoutMs: FX_RATE_FETCH_TIMEOUT_MS,
    },
  );
}

export async function GET() {
  try {
    const upstream = getExchangeRateApi();
    const body = await getOrFetchCachedFxRate(upstream, () => fetchUpstreamFxRate(upstream));
    return NextResponse.json(body, CACHE_HEADERS);
  } catch (error) {
    return handleApiError(error, 'fxRateProxy');
  }
}
