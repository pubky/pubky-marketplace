import { getCdnUrl, getNexusUrl } from '@/config/nexus';
import { httpResponseToError, safeFetch } from '@/libs/error/error.http';
import { ErrorService } from '@/libs/error/error.types';
import { HttpMethod, HttpStatusCode, JSON_HEADERS } from '@/libs/http/http.types';
import { withIoDeadline } from '@/libs/http/io-deadline';
import { PARSE_JSON_WITH_BODY_EXCERPT, parseResponseOrThrow } from '@/libs/http/response.utils';
import { nexusQueryClient } from './nexus.query-client';
import type {
  TBuildUrlWithQueryParams,
  TCreateFetchOptionsParams,
  TFetchNexusParams,
  TQueryNexusParams,
} from './nexus.utils.types';

const FETCH_NEXUS_OPERATION = 'fetchNexus';

export function buildNexusUrl(endpoint: string): string {
  return `${getNexusUrl()}/${endpoint}`;
}

export function buildCdnUrl(endpoint: string): string {
  return `${getCdnUrl()}/${endpoint}`;
}

/**
 * Encodes a path segment to ensure safe URL construction
 * @param segment - The path segment to encode
 * @returns Encoded path segment safe for URL interpolation
 */
export function encodePathSegment(segment: string): string {
  return encodeURIComponent(segment);
}

/**
 * Builds a Nexus URL with query parameters, excluding specified path parameter keys
 * @param baseRoute - The base route path (e.g., 'post/123/details')
 * @param params - Object containing all parameters
 * @param excludeKeys - Array of keys that are path parameters and should be excluded from query string
 * @returns Full Nexus URL with query parameters appended
 */
export function buildUrlWithQuery({ baseRoute, params, excludeKeys = [], baseUrl }: TBuildUrlWithQueryParams): string {
  const queryParams = new URLSearchParams();

  // Add only query parameters (exclude path params)
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && !excludeKeys.includes(key)) {
      queryParams.append(key, String(value));
    }
  });

  const queryString = queryParams.toString();
  const relativeUrl = queryString ? `${baseRoute}?${queryString}` : baseRoute;

  return baseUrl !== undefined ? `${baseUrl}/${relativeUrl}` : buildNexusUrl(relativeUrl);
}

/**
 * Utility function to create fetch options with common headers.
 * Body must be a string (typically JSON.stringify'd) to ensure safe query key serialization.
 */
export function createFetchOptions({ method = HttpMethod.GET, body }: TCreateFetchOptionsParams = {}): RequestInit {
  const options: RequestInit = {
    method,
    headers: JSON_HEADERS,
  };

  if (body) options.body = body;

  return options;
}

/**
 * Raw fetch function without retry logic.
 * Used internally by queryNexus and for cases where retry is not desired.
 *
 * @param url - Full API endpoint URL
 * @param method - HTTP method (default: 'GET')
 * @param body - JSON string body (use JSON.stringify for objects)
 * @returns Parsed response data
 * @throws {NexusError} When response is not ok or JSON parsing fails
 */
export async function fetchNexus<T>({
  url,
  method = HttpMethod.GET,
  body = null,
  timeoutMs,
  ioEndpoint,
}: TFetchNexusParams): Promise<T> {
  const fetchAndRead = async (signal?: AbortSignal): Promise<T> => {
    const response = await safeFetch(
      url,
      { ...createFetchOptions({ method, body }), ...(signal ? { signal } : {}) },
      ErrorService.Nexus,
      FETCH_NEXUS_OPERATION,
    );
    if (!response.ok) {
      throw httpResponseToError(response, ErrorService.Nexus, FETCH_NEXUS_OPERATION, url);
    }
    return parseResponseOrThrow<T>(
      response,
      ErrorService.Nexus,
      FETCH_NEXUS_OPERATION,
      url,
      PARSE_JSON_WITH_BODY_EXCERPT,
    );
  };
  return timeoutMs === undefined
    ? fetchAndRead()
    : withIoDeadline(fetchAndRead, {
        service: ErrorService.Nexus,
        operation: FETCH_NEXUS_OPERATION,
        timeoutMs,
        ioEndpoint,
      });
}

/**
 * Like {@link fetchNexus} (one attempt, no retry) for a route whose absence is
 * an ordinary answer: a 404 resolves to `null` instead of an error. No
 * `AppError` is built for it, so nothing is logged or reported for a missing
 * record or a route the index does not serve. Every other failure throws as
 * `fetchNexus` does.
 */
export async function fetchNexusIfFound<T>({
  url,
  timeoutMs,
  ioEndpoint,
}: Pick<TFetchNexusParams, 'url' | 'timeoutMs' | 'ioEndpoint'>): Promise<T | null> {
  const fetchAndRead = async (signal?: AbortSignal): Promise<T | null> => {
    const response = await safeFetch(
      url,
      { ...createFetchOptions(), ...(signal ? { signal } : {}) },
      ErrorService.Nexus,
      FETCH_NEXUS_OPERATION,
    );
    if (response.status === HttpStatusCode.NOT_FOUND) return null;
    if (!response.ok) {
      throw httpResponseToError(response, ErrorService.Nexus, FETCH_NEXUS_OPERATION, url);
    }
    return parseResponseOrThrow<T>(
      response,
      ErrorService.Nexus,
      FETCH_NEXUS_OPERATION,
      url,
      PARSE_JSON_WITH_BODY_EXCERPT,
    );
  };
  return timeoutMs === undefined
    ? fetchAndRead()
    : withIoDeadline(fetchAndRead, {
        service: ErrorService.Nexus,
        operation: FETCH_NEXUS_OPERATION,
        timeoutMs,
        ioEndpoint,
      });
}

/** Like fetchNexus but for endpoints that return no body (e.g. PUT v0/ingest); throws on non-ok. */
export async function fetchNexusNoContent({ url, method }: Pick<TFetchNexusParams, 'url' | 'method'>): Promise<void> {
  const response = await safeFetch(url, createFetchOptions({ method }), ErrorService.Nexus, FETCH_NEXUS_OPERATION);
  if (!response.ok) {
    throw httpResponseToError(response, ErrorService.Nexus, FETCH_NEXUS_OPERATION, url);
  }
}

export type NexusIfFoundResult<T> = { found: true; data: T } | { found: false };

/**
 * Queries Nexus API with TanStack Query caching and retry logic for transient
 * failures (5xx, 429, network), while resolving HTTP 404 to `{ found: false }`
 * inside `queryFn` so expected absence never retries or reports an error and
 * never collides with an HTTP 200 JSON `null` response.
 */
export async function queryNexusIfFound<T>({
  url,
  timeoutMs,
  totalTimeoutMs,
  ioEndpoint,
}: Pick<TQueryNexusParams, 'url' | 'timeoutMs' | 'totalTimeoutMs' | 'ioEndpoint'>): Promise<NexusIfFoundResult<T>> {
  const queryKey = ['nexus-if-found', url];
  const query = () =>
    nexusQueryClient.fetchQuery({
      queryKey,
      queryFn: async (): Promise<NexusIfFoundResult<T>> => {
        const fetchAndRead = async (signal?: AbortSignal): Promise<NexusIfFoundResult<T>> => {
          const response = await safeFetch(
            url,
            { ...createFetchOptions(), ...(signal ? { signal } : {}) },
            ErrorService.Nexus,
            FETCH_NEXUS_OPERATION,
          );
          if (response.status === HttpStatusCode.NOT_FOUND) return { found: false };
          if (!response.ok) {
            throw httpResponseToError(response, ErrorService.Nexus, FETCH_NEXUS_OPERATION, url);
          }
          const data = await parseResponseOrThrow<T>(
            response,
            ErrorService.Nexus,
            FETCH_NEXUS_OPERATION,
            url,
            PARSE_JSON_WITH_BODY_EXCERPT,
          );
          return { found: true, data };
        };
        return timeoutMs === undefined
          ? fetchAndRead()
          : withIoDeadline(fetchAndRead, {
              service: ErrorService.Nexus,
              operation: FETCH_NEXUS_OPERATION,
              timeoutMs,
              ioEndpoint,
            });
      },
    });
  if (totalTimeoutMs === undefined) return query();
  return withIoDeadline(
    async (signal) => {
      const cancel = () => {
        void nexusQueryClient.cancelQueries({ queryKey, exact: true });
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        return await query();
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
    { service: ErrorService.Nexus, operation: 'queryNexusIfFound', timeoutMs: totalTimeoutMs, ioEndpoint },
  );
}

/**
 * Queries Nexus API with automatic retry logic via TanStack Query.
 * Body must be a string (typically JSON.stringify'd) to ensure proper cache key serialization.
 *
 * @param url - Full API endpoint URL
 * @param method - HTTP method (default: 'GET')
 * @param body - JSON string body (use JSON.stringify for objects)
 * @returns Parsed response data
 * @throws {NexusError} When response is not ok after all retries
 */
export async function queryNexus<T>({
  url,
  method = HttpMethod.GET,
  body = null,
  timeoutMs,
  totalTimeoutMs,
  ioEndpoint,
}: TQueryNexusParams): Promise<T> {
  const queryKey = ['nexus', url, method, body];
  const query = () =>
    nexusQueryClient.fetchQuery({
      queryKey,
      queryFn: () => fetchNexus<T>({ url, method, body, timeoutMs, ioEndpoint }),
    });
  if (totalTimeoutMs === undefined) return query();
  // TanStack pauses retries when offline or hidden. Bound that pure query too,
  // so it cannot hold the auth lock or restart after the caller has timed out.
  return withIoDeadline(
    async (signal) => {
      const cancel = () => {
        void nexusQueryClient.cancelQueries({ queryKey, exact: true });
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        return await query();
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
    { service: ErrorService.Nexus, operation: 'queryNexus', timeoutMs: totalTimeoutMs, ioEndpoint },
  );
}
